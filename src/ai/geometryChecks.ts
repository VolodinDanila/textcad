import { measureVolume } from 'replicad'
import type { EvaluationResult } from '../dsl/evaluator.ts'

type CubeRequest = { kind: 'cube'; sideMm: number } | { kind: 'invalid_cube'; dimensionsMm: number[] }

/** Deliberately narrow: a plain cube with a side or three equal dimensions.
 * Requests for holes, chamfers, assemblies or arbitrary edits are not claimed
 * to be semantically validated by this check.
 */
export function parsePlainCubeRequest(request: string): CubeRequest | undefined {
    const text = request.toLowerCase().replace(/ё/g, 'е').trim().replace(/[.!?;]+$/, '').trim()
    const object = text.match(/^(?:(?:сделай|сделать|создай|создать|построй|построить|нужен|хочу|create|make|build)\s+(?:a\s+)?)?(?:куб(?:ик)?|cube)(?![a-zа-я])\s*(.*)$/u)
    if (!object) return
    const sizes = object[1].replace(/^(?:со\s+стороной|стороной|с\s+ребром|ребром|размером|все\s+грани\s+по|with\s+side(?:\s+length)?|of\s+side(?:\s+length)?)\s*/u, '')
    const dimension = String.raw`(\d+(?:[.,]\d+)?)\s*(миллиметр(?:а|ов)?|сантиметр(?:а|ов)?|millimeters?|millimetres?|centimeters?|centimetres?|мм|см|mm|cm|м|m)?`
    const match = sizes.match(new RegExp(`^${dimension}(?:\\s*(?:на|[xх×*])\\s*${dimension}\\s*(?:на|[xх×*])\\s*${dimension})?$`, 'u'))
    if (!match) return
    const triples = match[3] !== undefined
    const values = triples ? [match[1], match[3], match[5]] : [match[1]]
    const units = triples ? [match[2], match[4], match[6]] : [match[2]]
    // A unit on the last dimension scopes the entire triplet. Mixed units must
    // be explicit on all three values; otherwise leave the request unclassified.
    if (triples && units.some(Boolean) && !(units[0] === undefined && units[1] === undefined) && !units.every(Boolean)) return
    const defaultUnit = triples && !units[0] && !units[1] ? units[2] : undefined
    const factor = (unit?: string) => unit && /^(см|cm|сантиметр|centimet)/.test(unit) ? 10 : unit === 'м' || unit === 'm' ? 1000 : 1
    const dimensionsMm = values.map((value, i) => Number(value.replace(',', '.')) * factor(units[i] ?? defaultUnit))
    if (dimensionsMm.some((n) => !Number.isFinite(n) || n <= 0)) return
    if (dimensionsMm.some((n) => Math.abs(n - dimensionsMm[0]) > 1e-8)) return { kind: 'invalid_cube', dimensionsMm }
    return { kind: 'cube', sideMm: dimensionsMm[0] }
}

export function plainCubeRequestError(request: string): string | undefined {
    const expected = parsePlainCubeRequest(request)
    if (expected?.kind === 'invalid_cube') {
        return `В запросе куб с разными размерами: ${expected.dimensionsMm.join('×')} мм. Уточните сторону куба.`
    }
}

export function checkRequestedGeometry(result: EvaluationResult, request: string): string | undefined {
    const expected = parsePlainCubeRequest(request)
    if (!expected) return
    if (expected.kind === 'invalid_cube') return plainCubeRequestError(request)
    const side = expected.sideMm
    const root = result.roots[0]
    if (result.roots.length !== 1 || !root || root.solidCount !== 1) {
        return 'Запрошен один куб, но модель построила другой набор тел.'
    }
    const edges = root.shape.edges
    const faces = root.shape.faces
    try {
        // Edge lengths and volume are invariant under translation and rotation.
        // A mere bounding box check would reject a correctly rotated cube.
        const tolerance = Math.max(1e-5, side * 1e-5)
        const correct = edges.length === 12 && faces.length === 6
            && edges.every((edge) => edge.geomType === 'LINE' && Math.abs(edge.length - side) <= tolerance)
            && faces.every((face) => face.geomType === 'PLANE')
            && Math.abs(measureVolume(root.shape) - side ** 3) <= Math.max(1e-8, side ** 3 * 1e-5)
        if (correct) return
        const box = root.shape.boundingBox
        let bounds: [[number, number, number], [number, number, number]]
        try { bounds = box.bounds } finally { box.delete() }
        const dimensions = bounds[0].map((n, i) => Math.round((bounds[1][i] - n) * 10000) / 10000).join('×')
        return `Запрошен куб со стороной ${side} мм. Полученное тело имеет габариты ${dimensions} мм и не соответствует запросу.`
    } finally {
        edges.forEach((edge) => edge.delete())
        faces.forEach((face) => face.delete())
    }
}
