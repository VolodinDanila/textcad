import assert from 'node:assert/strict'
import test from 'node:test'
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three'
import type { CadMesh } from '../../src/cad/meshCadModel.ts'
import { meshTarget } from '../../src/cad/modelSelection.ts'
import { applyBodyVisibility, reconcileVisibility, visibleSceneNodes, visibleSelectionRanges } from '../../src/cad/modelVisibility.ts'
import { createSketchDisplay } from '../../src/components/Viewport/sketchDisplay.ts'
import { sceneBoundingSphere } from '../../src/components/Viewport/sceneBounds.ts'

const bodies = [{ name: 'base', inputs: ['s'], published: false }, { name: 'final', inputs: ['base'], published: true }]
const mesh: CadMesh = {
    vertices: [-1, -1, 0, 1, -1, 0, 0, 1, 0, -1, -1, -5, 1, -1, -5, 0, 1, -5],
    normals: Array(18).fill(0), triangles: [0, 1, 2, 3, 4, 5], bodyCount: 2,
    bodies: [
        { name: 'base', start: 0, count: 3, faces: [{ start: 0, count: 3, faceIndex: 0 }] },
        { name: 'final', start: 3, count: 3, faces: [{ start: 3, count: 3, faceIndex: 0 }] },
    ],
}

test('sketches and intermediate bodies start hidden; explicit choices survive rebuilds and new names use defaults', () => {
    assert.deepEqual([...visibleSceneNodes(['s'], bodies, new Map())], ['body:final'])
    const overrides = new Map([['sketch:s', true], ['body:final', false], ['body:base', true], ['sketch:deleted', true]])
    const retained = reconcileVisibility(overrides, ['s', 'new'], bodies)
    assert.equal(retained.has('sketch:deleted'), false)
    assert.deepEqual([...visibleSceneNodes(['s', 'new'], bodies, retained)], ['sketch:s', 'body:base'])
})

test('hiding the front body reveals the body behind it to the real Three.js raycaster', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(mesh.vertices, 3))
    geometry.setIndex(mesh.triangles)
    const material = new MeshBasicMaterial()
    const model = new Mesh(geometry, [material])
    const raycaster = new Raycaster(new Vector3(0, 0, 10), new Vector3(0, 0, -1))
    const positions = geometry.getAttribute('position')
    applyBodyVisibility(model, mesh, new Set(['body:final']))
    const hit = raycaster.intersectObject(model, false)[0]
    assert.deepEqual(meshTarget(mesh, hit.faceIndex ?? undefined), { nodeId: 'body:final', faceIndex: 0 })
    applyBodyVisibility(model, mesh, new Set(['body:base']))
    assert.equal(raycaster.intersectObject(model, false)[0].point.z, 0)
    applyBodyVisibility(model, mesh, new Set())
    assert.equal(model.visible, false)
    assert.deepEqual(raycaster.intersectObject(model, false), [])
    assert.equal(geometry.getAttribute('position'), positions)
    assert.equal(mesh.triangles.length, 6)
    geometry.dispose(); material.dispose()
})

test('hidden solids and selected sketches never receive a solid highlight; visible intermediate bodies select themselves', () => {
    const visible = new Set(['body:final', 'sketch:s'])
    assert.deepEqual(visibleSelectionRanges(mesh, { nodeId: 'body:base' }, bodies, visible), [])
    assert.deepEqual(visibleSelectionRanges(mesh, { nodeId: 'body:base', faceIndex: 0 }, bodies, visible), [])
    assert.deepEqual(visibleSelectionRanges(mesh, { nodeId: 'sketch:s' }, bodies, visible), [])
    visible.add('body:base')
    assert.deepEqual(visibleSelectionRanges(mesh, { nodeId: 'body:base' }, bodies, visible), [mesh.bodies[0]])
})

test('sketch contour display can be shown, selected and hidden independently of all solid geometry', () => {
    const display = createSketchDisplay({ name: 's', positions: [-10, 0, 0, 10, 0, 0] }, 'light')
    display.update(true, true, false)
    assert.equal(display.lines.material.color.getHex(), 0xf0ad4e)
    assert.equal(display.lines.visible, true)
    assert.equal(display.lines.material.depthTest, false)
    const raycaster = new Raycaster(new Vector3(0, 0, 10), new Vector3(0, 0, -1))
    assert.equal(raycaster.intersectObject(display.lines)[0].object.userData.nodeId, 'sketch:s')
    display.update(false, false, false)
    assert.equal(display.lines.visible, false)
    display.dispose()
})

test('hidden remote geometry never changes the fitted bounds, and sketch-only scenes have useful bounds', () => {
    const sketches = [{ name: 'remote', positions: [1000, 0, 0, 1010, 0, 0] }]
    const visible = new Set(['body:final'])
    const sphere = sceneBoundingSphere(mesh, sketches, visible)!
    assert.ok(sphere.radius < 2)
    visible.add('sketch:remote')
    assert.ok(sceneBoundingSphere(mesh, sketches, visible)!.radius > 500)
    assert.equal(sceneBoundingSphere(mesh, sketches, new Set()), null)
    assert.equal(sceneBoundingSphere(null, sketches, new Set(['sketch:remote']))!.radius, 5)
})
