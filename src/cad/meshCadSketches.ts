import { isShape3D, makeCompound, Plane, Sketches } from 'replicad'
import type { EvaluatedSketchArtifact } from '../dsl/evaluator.ts'

export type SketchLines = { name: string; positions: number[] }

/** Sample the actual sketch contours (including holes) on their evaluated world planes. */
export function meshCadSketches(sketches: readonly EvaluatedSketchArtifact[]): SketchLines[] {
    return sketches.map(({ name, drawing, frame }) => {
        const plane = new Plane(frame.origin, frame.xDirection, frame.normal)
        try {
            const sketch = drawing.sketchOnPlane(plane)
            try {
                const faces = sketch instanceof Sketches ? sketch.faces() : sketch.face()
                // makeCompound owns faces; the temporary sketch keeps its own wires.
                const compound = makeCompound([faces])
                try {
                    if (!isShape3D(compound)) throw new Error('Could not display sketch contours')
                    return { name, positions: compound.meshEdges({ tolerance: 0.05, angularTolerance: 0.1 }).lines }
                } finally { compound.delete() }
            } finally {
                if (sketch instanceof Sketches) sketch.sketches.forEach((item) => item.delete())
                else if ('delete' in sketch && typeof sketch.delete === 'function') sketch.delete()
            }
        } finally { plane.delete() }
    })
}
