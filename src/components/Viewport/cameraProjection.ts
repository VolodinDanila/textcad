import { MathUtils, OrthographicCamera, PerspectiveCamera, Sphere, Vector3 } from 'three'

export type ProjectionMode = 'perspective' | 'orthographic'
export type ViewportCamera = PerspectiveCamera | OrthographicCamera

const FOV = 50

export function cameraViewHeight(camera: ViewportCamera, target: Vector3): number {
    return camera instanceof OrthographicCamera
        ? (camera.top - camera.bottom) / camera.zoom
        : 2 * camera.position.distanceTo(target) * Math.tan(MathUtils.degToRad(camera.fov / 2)) / camera.zoom
}

export function resizeCamera(camera: ViewportCamera, aspect: number) {
    if (camera instanceof PerspectiveCamera) camera.aspect = aspect
    else {
        const halfHeight = (camera.top - camera.bottom) / 2
        camera.left = -halfHeight * aspect
        camera.right = halfHeight * aspect
    }
    camera.updateProjectionMatrix()
}

/** Match the visible scale on the orbit target's plane, including orthographic zoom. */
export function changeCameraProjection(camera: ViewportCamera, mode: ProjectionMode, target: Vector3): ViewportCamera {
    if ((camera instanceof OrthographicCamera) === (mode === 'orthographic')) return camera
    const aspect = camera instanceof PerspectiveCamera ? camera.aspect : (camera.right - camera.left) / (camera.top - camera.bottom)
    const halfHeight = cameraViewHeight(camera, target) / 2
    const next = mode === 'orthographic'
        ? new OrthographicCamera(-halfHeight * aspect, halfHeight * aspect, halfHeight, -halfHeight, camera.near, camera.far)
        : new PerspectiveCamera(FOV, aspect, camera.near, camera.far)
    next.up.copy(camera.up)
    next.position.copy(camera.position)
    next.quaternion.copy(camera.quaternion)
    if (next instanceof PerspectiveCamera) {
        const direction = camera.position.clone().sub(target).normalize()
        const distance = halfHeight / Math.tan(MathUtils.degToRad(FOV / 2))
        next.position.copy(target).addScaledVector(direction, distance)
        next.near = Math.min(next.near, Math.max(distance / 10000, 1e-7))
        next.far = Math.max(next.far, distance * 100)
    }
    next.updateProjectionMatrix()
    next.updateMatrixWorld()
    return next
}

export function fitCameraToSphere(camera: ViewportCamera, target: Vector3, sphere: Sphere) {
    const aspect = camera instanceof PerspectiveCamera ? camera.aspect : (camera.right - camera.left) / (camera.top - camera.bottom)
    const halfFov = MathUtils.degToRad(FOV / 2)
    const distance = sphere.radius / Math.sin(Math.min(halfFov, Math.atan(Math.tan(halfFov) * aspect))) * 1.15
    const direction = camera.position.clone().sub(target).normalize()
    if (direction.lengthSq() === 0) direction.set(1, -1, 0.75).normalize()
    target.copy(sphere.center)
    camera.position.copy(target).addScaledVector(direction, distance)
    camera.zoom = 1
    if (camera instanceof OrthographicCamera) {
        const halfHeight = sphere.radius * 1.15 / Math.min(aspect, 1)
        camera.top = halfHeight
        camera.bottom = -halfHeight
        camera.left = -halfHeight * aspect
        camera.right = halfHeight * aspect
    }
    camera.near = Math.max(1e-7, sphere.radius / 1000)
    camera.far = Math.max(1000, distance + sphere.radius * 20)
    camera.lookAt(target)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    return distance
}
