import type { CadExportFormat } from '../cad/exportCad.ts'

type CadExportHandle = {
    name: string
    createWritable: () => Promise<{
        write: (data: Blob) => Promise<void>
        close: () => Promise<void>
        abort: () => Promise<void>
    }>
}

type ExportPickerWindow = Window & {
    showSaveFilePicker?: (options: {
        suggestedName: string
        types: Array<{ description: string; accept: Record<string, string[]> }>
    }) => Promise<CadExportHandle>
}

export function cadExportFileName(documentName: string, format: CadExportFormat) {
    const base = documentName.trim().replace(/\.(textcad|step|stp|stl)$/i, '') || 'model'
    return `${base}.${format}`
}

export async function writeCadExport(handle: CadExportHandle, blob: Blob) {
    const writable = await handle.createWritable()
    try {
        await writable.write(blob)
        await writable.close()
    } catch (error) {
        try { await writable.abort() } catch { /* Preserve the original write error. */ }
        throw error
    }
}

function downloadCadExport(name: string, blob: Blob) {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    try {
        anchor.href = url
        anchor.download = name
        anchor.hidden = true
        document.body.append(anchor)
        anchor.click()
    } finally {
        anchor.remove()
        // Give the browser time to consume a potentially large CAD file.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    }
}

export async function saveCadExport(
    documentName: string,
    format: CadExportFormat,
    createBlob: () => Promise<Blob>,
): Promise<string | null> {
    const name = cadExportFileName(documentName, format)
    const pickerWindow = window as ExportPickerWindow
    let handle: CadExportHandle | null = null
    if (pickerWindow.showSaveFilePicker) {
        try {
            // Open the picker before awaiting CAD work to preserve the click's user activation.
            handle = await pickerWindow.showSaveFilePicker({
                suggestedName: name,
                types: [{ description: format.toUpperCase(), accept: {
                    [format === 'step' ? 'model/step' : 'model/stl']: [`.${format}`],
                } }],
            })
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') return null
            // Sandboxed browser views may disallow the native picker but permit downloads.
            if (!(error instanceof DOMException && error.name === 'SecurityError')) throw error
        }
    }
    const blob = await createBlob()
    if (handle) await writeCadExport(handle, blob)
    else downloadCadExport(name, blob)
    return handle?.name ?? name
}
