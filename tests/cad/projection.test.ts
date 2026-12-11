import assert from 'node:assert/strict'
import test from 'node:test'
import { BoxGeometry, Mesh, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from 'three'
import { cameraViewHeight, changeCameraProjection, fitCameraToSphere, resizeCamera } from '../../src/components/Viewport/cameraProjection.ts'
import { gridSpacing, gridViewMetrics } from '../../src/components/Viewport/gridScale.ts'

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`)

test('switching projection preserves the orbit target, direction and visible scale on its plane', () => {
    const target = new Vector3(100, -50, 20)
    const perspective = new PerspectiveCamera(50, 1.7, 0.01, 10000)
    perspective.up.set(0, 0, 1)
    perspective.position.copy(target).add(new Vector3(80, -80, 60))
    perspective.lookAt(target)
    perspective.updateMatrixWorld()
    const right = new Vector3(1, 0, 0).applyQuaternion(perspective.quaternion)
    const point = target.clone().addScaledVector(right, 15)
    const original = point.clone().project(perspective)
    const orthographic = changeCameraProjection(perspective, 'orthographic', target)
    assert.ok(orthographic instanceof OrthographicCamera)
    close(point.clone().project(orthographic).x, original.x)
    close(target.clone().project(orthographic).x, 0)
    close(target.clone().project(orthographic).y, 0)
    assert.deepEqual(orthographic.quaternion.toArray(), perspective.quaternion.toArray())
    close(cameraViewHeight(orthographic, target), cameraViewHeight(perspective, target))
    assert.deepEqual(target.toArray(), [100, -50, 20])
    const restored = changeCameraProjection(orthographic, 'perspective', target)
    close(restored.position.distanceTo(perspective.position), 0)
    close(point.clone().project(restored).x, original.x)
})

test('orthographic zoom and pan survive a round trip through perspective', () => {
    const target = new Vector3(30, 40, 50)
    const orthographic = new OrthographicCamera(-80, 80, 50, -50, 0.1, 10000)
    orthographic.up.set(0, 0, 1)
    orthographic.position.copy(target).add(new Vector3(120, -120, 100))
    orthographic.lookAt(target)
    orthographic.zoom = 4
    orthographic.updateProjectionMatrix()
    orthographic.updateMatrixWorld()
    const perspective = changeCameraProjection(orthographic, 'perspective', target)
    close(cameraViewHeight(perspective, target), 25)
    close(target.clone().project(perspective).x, 0)
    close(target.clone().project(perspective).y, 0)
    const restored = changeCameraProjection(perspective, 'orthographic', target)
    close(cameraViewHeight(restored, target), 25)
})

test('orthographic size is independent of depth, while perspective retains depth foreshortening', () => {
    const perspective = new PerspectiveCamera(50, 1, 0.1, 1000)
    perspective.position.z = 100
    perspective.updateMatrixWorld()
    const orthographic = changeCameraProjection(perspective, 'orthographic', new Vector3())
    const near = new Vector3(5, 0, 20)
    const far = new Vector3(5, 0, -20)
    close(near.clone().project(orthographic).x, far.clone().project(orthographic).x)
    assert.ok(near.clone().project(perspective).x > far.clone().project(perspective).x)
})

test('resizing either camera preserves vertical scale and avoids distorted proportions', () => {
    const target = new Vector3()
    const perspective = new PerspectiveCamera(50, 1.6, 0.1, 1000)
    perspective.position.z = 100
    perspective.updateMatrixWorld()
    for (const camera of [perspective, changeCameraProjection(perspective, 'orthographic', target)]) {
        const height = cameraViewHeight(camera, target)
        for (const aspect of [0.4, 1, 2.5]) {
            resizeCamera(camera, aspect)
            close(cameraViewHeight(camera, target), height)
            const x = new Vector3(10, 0, 0).project(camera).x
            const y = new Vector3(0, 10, 0).project(camera).y
            close(x * aspect, y)
        }
    }
})

test('automatic fit keeps small, large and offset bodies visible in both projections', () => {
    for (const radius of [0.001, 50, 100000]) {
        for (const aspect of [0.4, 2]) {
            for (const camera of [new PerspectiveCamera(50, aspect), new OrthographicCamera(-aspect, aspect, 1, -1)]) {
                const target = new Vector3()
                const sphere = new Sphere(new Vector3(radius * 10, radius * -5, radius), radius)
                camera.position.set(1, -1, 0.75)
                fitCameraToSphere(camera, target, sphere)
                const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
                const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
                for (const axis of [right, up]) {
                    for (const sign of [-1, 1]) {
                        const point = sphere.center.clone().addScaledVector(axis, radius * sign).project(camera)
                        assert.ok(Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && Math.abs(point.z) < 1)
                    }
                }
            }
        }
    }
})

test('adaptive grid follows orthographic zoom instead of the fixed orbit distance', () => {
    const target = new Vector3()
    const camera = new OrthographicCamera(-100, 100, 100, -100)
    camera.position.z = 100
    const metrics = () => gridViewMetrics(100, 50, 700, 20, cameraViewHeight(camera, target))
    const initial = metrics()
    camera.zoom = 100
    const zoomed = metrics()
    close(initial.worldUnitsPerPixel / zoomed.worldUnitsPerPixel, 100)
    assert.ok(gridSpacing(zoomed.worldUnitsPerPixel) < gridSpacing(initial.worldUnitsPerPixel))
    camera.zoom = 0.001
    assert.ok(metrics().extent > cameraViewHeight(camera, target))
})

test('face raycasting remains correct after switching projections', () => {
    const perspective = new PerspectiveCamera(50, 1, 0.1, 1000)
    perspective.position.z = 100
    perspective.updateMatrixWorld()
    const mesh = new Mesh(new BoxGeometry(10, 10, 10), new MeshBasicMaterial())
    const raycaster = new Raycaster()
    for (const camera of [perspective, changeCameraProjection(perspective, 'orthographic', new Vector3())]) {
        raycaster.setFromCamera(new Vector2(), camera)
        const hit = raycaster.intersectObject(mesh)[0]
        assert.ok(hit)
        close(hit.point.z, 5)
    }
    mesh.geometry.dispose()
    mesh.material.dispose()
})
