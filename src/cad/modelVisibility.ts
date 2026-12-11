import type { CadMesh } from './meshCadModel.ts'
import type { Mesh } from 'three'
import { relatedBodyNames, selectionRanges, type ModelBodyInfo, type ModelTarget } from './modelSelection.ts'

export function visibleSceneNodes(sketches: readonly string[], bodies: readonly ModelBodyInfo[], overrides: ReadonlyMap<string, boolean>) {
    const visible = new Set<string>()
    for (const name of sketches) if (overrides.get(`sketch:${name}`) ?? false) visible.add(`sketch:${name}`)
    for (const body of bodies) if (overrides.get(`body:${body.name}`) ?? body.published) visible.add(`body:${body.name}`)
    return visible
}

export function reconcileVisibility(overrides: ReadonlyMap<string, boolean>, sketches: readonly string[], bodies: readonly ModelBodyInfo[]) {
    const known = new Set([...sketches.map((name) => `sketch:${name}`), ...bodies.map(({ name }) => `body:${name}`)])
    return new Map([...overrides].filter(([id]) => known.has(id)))
}

export function visibleBodyRanges(mesh: CadMesh, visible: ReadonlySet<string>) {
    return mesh.bodies.filter(({ name }) => visible.has(`body:${name}`))
}

export function applyBodyVisibility(model: Mesh, mesh: CadMesh, visible: ReadonlySet<string>) {
    const ranges = visibleBodyRanges(mesh, visible)
    model.geometry.clearGroups()
    for (const { start, count } of ranges) model.geometry.addGroup(start, count, 0)
    model.visible = ranges.length > 0
}

/** Sketches select their own lines; hidden geometry never receives a solid overlay. */
export function visibleSelectionRanges(mesh: CadMesh, target: ModelTarget | null, bodies: readonly ModelBodyInfo[], visible: ReadonlySet<string>) {
    if (!target || target.nodeId.startsWith('sketch:') || target.nodeId === 'sketches') return []
    const filtered = { ...mesh, bodies: visibleBodyRanges(mesh, visible) }
    if (target.nodeId === 'document' || target.nodeId === 'bodies') return filtered.bodies
    if (target.faceIndex !== undefined) return selectionRanges(filtered, target, bodies)
    const direct = filtered.bodies.find(({ name }) => target.nodeId === `body:${name}` || target.nodeId === `feature:${name}`)
    if (direct) return [direct]
    // Selecting a hidden body does not highlight another body that happens to use it.
    if (target.nodeId.startsWith('body:')) return []
    const related = new Set(relatedBodyNames(target, bodies))
    return filtered.bodies.filter(({ name }) => related.has(name))
}
