import { exportSTEP, isShape3D, makeCompound } from 'replicad'
import { parseTextCad } from '../dsl/parser.ts'
import { analyzeTextCad } from '../dsl/semantic.ts'
import { evaluateTextCad } from '../dsl/evaluator.ts'
import type { Diagnostic } from '../dsl/diagnostics.ts'

export type CadExportFormat = 'step' | 'stl'

export class CadExportError extends Error {
    diagnostic?: Diagnostic

    constructor(message: string, diagnostic?: Diagnostic) {
        super(message)
        this.name = 'CadExportError'
        this.diagnostic = diagnostic
    }
}

/** Export a fresh evaluation of this source, never the last successful viewport mesh. */
export function createCadExport(source: string, format: CadExportFormat): Blob {
    const parsed = parseTextCad(source)
    if (parsed.diagnostics.length) throw new CadExportError('Исправьте ошибки в коде перед экспортом.', parsed.diagnostics[0])
    const analyzed = analyzeTextCad(parsed.document)
    if (analyzed.diagnostics.length) throw new CadExportError('Исправьте ошибки в коде перед экспортом.', analyzed.diagnostics[0])
    const result = evaluateTextCad(analyzed.program)
    try {
        if (result.diagnostics.length) throw new CadExportError('Исправьте ошибки в коде перед экспортом.', result.diagnostics[0])
        if (!result.roots.length) throw new CadExportError('Нет опубликованных тел для экспорта.')
        if (format === 'step') {
            return exportSTEP(result.roots.map(({ shape, name, label }) => ({
                shape, name: label || name, color: '#b0b0b0',
            })), { unit: 'MM', modelUnit: 'MM' })
        }
        // makeCompound takes ownership of its inputs; copy the roots so result cleanup stays valid.
        const compound = makeCompound(result.roots.map(({ shape }) => shape.clone()))
        try {
            if (!isShape3D(compound)) throw new CadExportError('Нет опубликованных тел для экспорта.')
            return compound.blobSTL({ binary: true, tolerance: 0.01, angularTolerance: 0.1 })
        } finally { compound.delete() }
    } finally {
        for (const artifact of result.artifacts) {
            if (artifact.kind === 'solid') artifact.shape.delete()
        }
    }
}
