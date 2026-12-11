import { Box3, Sphere, Vector3 } from 'three'
import type { CadMesh } from '../../cad/meshCadModel.ts'
import type { SketchLines } from '../../cad/meshCadSketches.ts'
import { visibleBodyRanges } from '../../cad/modelVisibility.ts'

export function sceneBoundingSphere(mesh: CadMesh | null, sketches: readonly SketchLines[], visible: ReadonlySet<string>) {
    const box = new Box3()
    const point = new Vector3()
    if (mesh) for (const body of visibleBodyRanges(mesh, visible)) {
        for (let i = body.start; i < body.start + body.count; i++) {
            box.expandByPoint(point.fromArray(mesh.vertices, mesh.triangles[i] * 3))
        }
    }
    for (const sketch of sketches) if (visible.has(`sketch:${sketch.name}`)) {
        for (let i = 0; i < sketch.positions.length; i += 3) box.expandByPoint(point.fromArray(sketch.positions, i))
    }
    return box.isEmpty() ? null : box.getBoundingSphere(new Sphere())
}
