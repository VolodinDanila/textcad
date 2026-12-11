import assert from 'node:assert/strict'
import test from 'node:test'
import opencascade from 'replicad-opencascadejs'
import { setOC } from 'replicad'
import { Box3, Vector3 } from 'three'
import { parseTextCad } from '../../src/dsl/parser.ts'
import { analyzeTextCad } from '../../src/dsl/semantic.ts'
import { evaluateTextCad } from '../../src/dsl/evaluator.ts'
import { meshCadSketches } from '../../src/cad/meshCadSketches.ts'

setOC(await opencascade())
const header = '[textcad version=1 default-length=mm default-angle=deg]'

function display(source: string) {
    const parsed = parseTextCad(`${header} ${source}`)
    assert.deepEqual(parsed.diagnostics, [])
    const analyzed = analyzeTextCad(parsed.document)
    assert.deepEqual(analyzed.diagnostics, [])
    const result = evaluateTextCad(analyzed.program)
    try {
        assert.deepEqual(result.diagnostics, [])
        return meshCadSketches(result.artifacts.filter((artifact) => artifact.kind === 'sketch'))
    } finally { result.artifacts.forEach((artifact) => { if (artifact.kind === 'solid') artifact.shape.delete() }) }
}

test('independent rectangular sketches produce only their four contour segments on XY, XZ and YZ', () => {
    for (const [plane, maximum] of [['XY', [13, 10, 5]], ['XZ', [13, 4, 11]], ['YZ', [3, 14, 11]]] as const) {
        const [sketch] = display(`[let s [sketch plane=${plane} origin=[3mm 4mm 5mm]
            [profile [rectangle origin=[0mm 0mm] width=10mm height=6mm]]]] [let b [extrude s length=5mm]] [root b]`)
        assert.equal(sketch.name, 's')
        assert.equal(sketch.positions.length, 24)
        const box = new Box3().setFromArray(sketch.positions)
        assert.deepEqual(box.min.toArray(), [3, 4, 5])
        assert.deepEqual(box.max.toArray(), maximum)
        for (let i = 0; i < sketch.positions.length; i += 6) {
            const length = new Vector3().fromArray(sketch.positions, i).distanceTo(new Vector3().fromArray(sketch.positions, i + 3))
            assert.ok(Math.abs(length - 10) < 1e-5 || Math.abs(length - 6) < 1e-5)
        }
    }
})

test('named planes use their origin, normal and local x direction', () => {
    const [sketch] = display(`[let w [plane origin=[3mm 4mm 5mm] normal=[0 2 0] x-direction=X]]
        [let s [sketch plane=w [profile [rectangle origin=[0mm 0mm] width=10mm height=6mm]]]] [let b [extrude s length=5mm]] [root b]`)
    const box = new Box3().setFromArray(sketch.positions)
    assert.deepEqual(box.min.toArray(), [3, 4, -1])
    assert.deepEqual(box.max.toArray(), [13, 4, 5])
})

test('curved outlines and inner holes remain separate contours without tessellation diagonals', () => {
    const [sketch] = display(`[let s [sketch plane=XY [profile [circle center=[0mm 0mm] radius=10mm]]
        [profile role=hole [circle center=[0mm 0mm] radius=3mm]]]] [let b [extrude s length=5mm]] [root b]`)
    const radii = new Set<number>()
    for (let i = 0; i < sketch.positions.length; i += 6) {
        const a = new Vector3().fromArray(sketch.positions, i)
        const b = new Vector3().fromArray(sketch.positions, i + 3)
        assert.equal(a.z, 0)
        assert.ok(Math.abs(a.length() - 3) < 1e-5 || Math.abs(a.length() - 10) < 1e-5)
        assert.ok(Math.abs(a.length() - b.length()) < 1e-5)
        radii.add(Math.round(a.length()))
    }
    assert.deepEqual([...radii].sort((a, b) => a - b), [3, 10])
})

test('one sketch can display multiple disconnected profiles without consuming its CAD geometry', () => {
    const source = `[let s [sketch plane=XY
        [profile [rectangle origin=[0mm 0mm] width=10mm height=6mm]]
        [profile [rectangle origin=[30mm 0mm] width=10mm height=6mm]]]] [let b [extrude s length=5mm]] [root b]`
    for (let run = 0; run < 3; run++) {
        const [sketch] = display(source)
        assert.equal(sketch.positions.length, 48)
        assert.deepEqual(new Box3().setFromArray(sketch.positions).max.toArray(), [40, 6, 0])
    }
})
