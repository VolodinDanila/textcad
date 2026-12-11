import assert from 'node:assert/strict'
import test from 'node:test'
import opencascade from 'replicad-opencascadejs'
import { setOC } from 'replicad'
import { checkRequestedGeometry, parsePlainCubeRequest, plainCubeRequestError } from '../../src/ai/geometryChecks.ts'
import { evaluateTextCad, type EvaluationResult } from '../../src/dsl/evaluator.ts'
import { parseTextCad } from '../../src/dsl/parser.ts'
import { analyzeTextCad } from '../../src/dsl/semantic.ts'

setOC(await opencascade())
const header = '[textcad version=1 default-length=mm default-angle=deg]'
const prism = (x: number, y: number, z: number) => `${header}
    [let s [sketch plane=XY [profile [rectangle origin=[0mm 0mm] width=${x}mm height=${y}mm]]]]
    [let b [extrude s length=${z}mm]]`

function withModel(source: string, check: (result: EvaluationResult) => void) {
    const parsed = parseTextCad(source)
    assert.deepEqual(parsed.diagnostics, [])
    const analyzed = analyzeTextCad(parsed.document)
    assert.deepEqual(analyzed.diagnostics, [])
    const evaluated = evaluateTextCad(analyzed.program)
    try { assert.deepEqual(evaluated.diagnostics, []); check(evaluated) }
    finally { for (const artifact of evaluated.artifacts) if (artifact.kind === 'solid') artifact.shape.delete() }
}

test('plain cube requests parse sizes, decimal commas and explicit units', () => {
    for (const [request, sideMm] of [
        ['сделать куб 10 на 10 на 10', 10],
        ['Создай куб со стороной 10 мм.', 10],
        ['сделай куб 20 мм', 20],
        ['нужен куб 15×15×15', 15],
        ['куб 1,5 на 1,5 на 1,5 см', 15],
        ['куб 1см x 10мм x 0.01м', 10],
        ['make a cube with side length 2 cm', 20],
        ['cube 0.1 mm', 0.1],
    ] as const) assert.deepEqual(parsePlainCubeRequest(request), { kind: 'cube', sideMm }, request)
})

test('unequal cube dimensions ask for clarification; compound or vague requests remain unclassified', () => {
    assert.match(plainCubeRequestError('куб 10 на 20 на 30')!, /разными размерами/)
    assert.equal(plainCubeRequestError('куб 10 на 10 на 10'), undefined)
    for (const request of ['куб', 'куб 0', 'куб -10', 'куб 10 с отверстием 2 мм',
        'куб 10мм x 10 x 10', 'добавь куб 10 мм к корпусу', 'цилиндр 10 мм',
        'уменьши куб до 10 мм', 'куб 1e999']) assert.equal(parsePlainCubeRequest(request), undefined, request)
})

test('a valid slab is rejected for the exact failed user request', () => {
    withModel(`${prism(100, 100, 10)} [root b]`, (result) => {
        assert.match(checkRequestedGeometry(result, 'сделать куб 10 на 10 на 10')!, /габариты 100×100×10 мм/)
    })
})

test('cubes must match requested size; tiny cubes do not pass an absolute large tolerance', () => {
    withModel(`${prism(20, 20, 20)} [root b]`, (result) => {
        assert.equal(checkRequestedGeometry(result, 'сделай куб 20 мм'), undefined)
        assert.ok(checkRequestedGeometry(result, 'куб 10мм'))
    })
    withModel(`${prism(0.1, 0.1, 0.1)} [root b]`, (result) => {
        assert.equal(checkRequestedGeometry(result, 'cube 0.1mm'), undefined)
        assert.ok(checkRequestedGeometry(result, 'cube 0.001mm'))
    })
})

test('a rotated and translated cube is accepted without requiring an axis-aligned bounding box', () => {
    withModel(`${prism(10, 10, 10)}
        [let rotated [rotate b axis=Z angle=37deg]]
        [let moved [translate rotated vector=[21mm -7mm 3mm]]] [root moved]`, (result) => {
        assert.equal(checkRequestedGeometry(result, 'сделать куб 10 на 10 на 10'), undefined)
    })
})

test('matching bounding boxes are insufficient: a cylinder and multiple solids are rejected', () => {
    withModel(`${header} [let s [sketch plane=XY [profile [circle center=[0mm 0mm] radius=5mm]]]]
        [let b [extrude s length=10mm]] [root b]`, (result) => {
        assert.ok(checkRequestedGeometry(result, 'куб 10мм'))
        assert.equal(checkRequestedGeometry(result, 'цилиндр 10мм'), undefined)
    })
    withModel(`${prism(10, 10, 10)}
        [let copies [pattern-linear b axis=X count=2 spacing=20mm]] [root copies]`, (result) => {
        assert.match(checkRequestedGeometry(result, 'куб 10мм')!, /другой набор тел/)
    })
})
