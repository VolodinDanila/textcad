import assert from 'node:assert/strict'
import test from 'node:test'
import opencascade from 'replicad-opencascadejs'
import { importSTEP, isShape3D, iterTopo, measureVolume, setOC } from 'replicad'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import type { BufferGeometry } from 'three'
import { CadExportError, createCadExport } from '../../src/cad/exportCad.ts'

setOC(await opencascade())
const header = '[textcad version=1 default-length=mm default-angle=deg]'
const cube = `[let s [sketch plane=XY [profile [rectangle origin=[0mm 0mm] width=10mm height=10mm]]]]
    [let a [extrude s length=10mm]]`
const multiple = `${header} ${cube}
    [let b [translate a vector=[30mm 0mm 0mm]]]
    [let hidden [translate a vector=[100mm 0mm 0mm]]]
    [root a label="First block"] [root b label="Second block"] [root a]`
const curved = `${header}
    [let s [sketch plane=XY [profile [circle center=[0mm 0mm] radius=10mm]]
        [profile role=hole [circle center=[0mm 0mm] radius=3mm]]]]
    [let a [extrude s length=8mm]] [root a]`
const close = (actual: number, expected: number, tolerance = 1e-5) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`)

function stlVolume(geometry: BufferGeometry) {
    const positions = geometry.getAttribute('position')
    const normals = geometry.getAttribute('normal')
    let volume = 0
    for (let i = 0; i < positions.count; i += 3) {
        const [ax, ay, az] = [positions.getX(i), positions.getY(i), positions.getZ(i)]
        const [bx, by, bz] = [positions.getX(i + 1), positions.getY(i + 1), positions.getZ(i + 1)]
        const [cx, cy, cz] = [positions.getX(i + 2), positions.getY(i + 2), positions.getZ(i + 2)]
        for (const n of [ax, ay, az, bx, by, bz, cx, cy, cz]) assert.ok(Number.isFinite(n))
        close(Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i)), 1, 1e-6)
        volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6
    }
    return volume
}

test('STEP round trip preserves both published solids, their labels, millimeters and world positions', async () => {
    const blob = createCadExport(multiple, 'step')
    const text = await blob.text()
    assert.match(text, /^ISO-10303-21;/)
    assert.match(text, /First block/)
    assert.match(text, /Second block/)
    assert.match(text, /SI_UNIT\(\.MILLI\.,\.METRE\.\)/)
    const shape = await importSTEP(blob)
    try {
        assert.ok(isShape3D(shape))
        close(measureVolume(shape), 2000)
        const solids = [...iterTopo(shape.wrapped, 'solid')]
        try { assert.equal(solids.length, 2) } finally { solids.forEach((s) => s.delete()) }
        const box = shape.boundingBox
        try {
            box.bounds[0].forEach((value) => close(value, 0))
            box.bounds[1].forEach((value, i) => close(value, [40, 10, 10][i]))
        } finally { box.delete() }
    } finally { shape.delete() }
})

test('binary STL contains both separate blocks exactly once and opens with an independent STL reader', async () => {
    const blob = createCadExport(multiple, 'stl')
    const data = await blob.arrayBuffer()
    const view = new DataView(data)
    const count = view.getUint32(80, true)
    assert.equal(count, 24)
    assert.equal(data.byteLength, 84 + 50 * count)
    const geometry = new STLLoader().parse(data)
    try {
        close(stlVolume(geometry), 2000)
        geometry.computeBoundingBox()
        assert.deepEqual(geometry.boundingBox!.min.toArray(), [0, 0, 0])
        assert.deepEqual(geometry.boundingBox!.max.toArray(), [40, 10, 10])
    } finally { geometry.dispose() }
})

test('STEP keeps curved geometry and through holes exact; STL approximates them within its tolerance', async () => {
    const expected = Math.PI * (100 - 9) * 8
    for (const format of ['step', 'stl'] as const) {
        const blob = createCadExport(curved, format)
        if (format === 'step') {
            const shape = await importSTEP(blob)
            try { assert.ok(isShape3D(shape)); close(measureVolume(shape), expected) } finally { shape.delete() }
        } else {
            const geometry = new STLLoader().parse(await blob.arrayBuffer())
            try { close(stlVolume(geometry), expected, expected * 0.002) } finally { geometry.dispose() }
        }
    }
})

test('export evaluates the requested source afresh and releases geometry between formats', async () => {
    for (const [height, format] of [[10, 'step'], [20, 'stl'], [5, 'step']] as const) {
        const source = `${header} ${cube.replace('length=10mm', `length=${height}mm`)} [root a]`
        const blob = createCadExport(source, format)
        if (format === 'step') {
            const shape = await importSTEP(blob)
            try { assert.ok(isShape3D(shape)); close(measureVolume(shape), 100 * height) } finally { shape.delete() }
        } else {
            const geometry = new STLLoader().parse(await blob.arrayBuffer())
            try { close(stlVolume(geometry), 100 * height) } finally { geometry.dispose() }
        }
    }
})

test('invalid syntax, references, failed CAD operations and sketch-only roots never produce an export', () => {
    for (const source of [
        '[textcad version=1',
        `${header} [root missing]`,
        `${header} ${cube.replace('length=10mm', 'length=0mm')} [root a]`,
        `${header} ${cube} [root s]`,
    ]) {
        for (const format of ['step', 'stl'] as const) assert.throws(() => createCadExport(source, format), CadExportError)
    }
})
