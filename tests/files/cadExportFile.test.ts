import assert from 'node:assert/strict'
import test from 'node:test'
import { cadExportFileName, saveCadExport, writeCadExport } from '../../src/files/cadExportFile.ts'

async function withGlobal(name: string, value: unknown, run: () => Promise<void>) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    try { await run() } finally {
        if (original) Object.defineProperty(globalThis, name, original)
        else Reflect.deleteProperty(globalThis, name)
    }
}

test('export filenames replace document extensions and preserve Unicode and version dots', () => {
    assert.equal(cadExportFileName('деталь.v2.TEXTCAD', 'step'), 'деталь.v2.step')
    assert.equal(cadExportFileName('part.step', 'stl'), 'part.stl')
    assert.equal(cadExportFileName('   ', 'step'), 'model.step')
})

test('opens the save picker before generating and writes the binary blob without changing it', async () => {
    const calls: string[] = []
    const blob = new Blob([new Uint8Array([0, 255, 17, 0])])
    const handle = { name: 'chosen.stl', createWritable: async () => ({
        write: async (value: Blob) => { assert.equal(value, blob); calls.push('write') },
        close: async () => { calls.push('close') },
        abort: async () => { calls.push('abort') },
    }) }
    await withGlobal('window', { showSaveFilePicker: async (options: { suggestedName: string }) => {
        assert.equal(options.suggestedName, 'part.stl'); calls.push('picker'); return handle
    } }, async () => {
        const name = await saveCadExport('part.textcad', 'stl', async () => { calls.push('generate'); return blob })
        assert.equal(name, 'chosen.stl')
    })
    assert.deepEqual(calls, ['picker', 'generate', 'write', 'close'])
})

test('cancelling the picker avoids all CAD work and file writes', async () => {
    await withGlobal('window', { showSaveFilePicker: async () => { throw new DOMException('Cancel', 'AbortError') } }, async () => {
        const name = await saveCadExport('part', 'step', async () => { assert.fail('must not generate'); return new Blob() })
        assert.equal(name, null)
    })
})

test('failed writes are aborted and the original error is reported', async () => {
    let aborted = false
    const error = new DOMException('Write failed', 'AbortError')
    const handle = { name: 'part.step', createWritable: async () => ({
        write: async () => { throw error },
        close: async () => { assert.fail('must not close') },
        abort: async () => { aborted = true },
    }) }
    await assert.rejects(writeCadExport(handle, new Blob()), (actual) => actual === error)
    assert.equal(aborted, true)
    await withGlobal('window', { showSaveFilePicker: async () => handle }, async () => {
        await assert.rejects(saveCadExport('part', 'step', async () => new Blob()), (actual) => actual === error)
    })
})

test('browsers without an available native picker download the blob with the correct filename', async () => {
    for (const unavailable of [undefined, async () => { throw new DOMException('Sandboxed', 'SecurityError') }]) {
        let clicked = false
        let removed = false
        const anchor = { href: '', download: '', hidden: false,
            click() { clicked = true }, remove() { removed = true },
        }
        await withGlobal('window', { showSaveFilePicker: unavailable, setTimeout: (callback: () => void) => callback() }, async () => {
            await withGlobal('document', { createElement: () => anchor, body: { append: () => {} } }, async () => {
                assert.equal(await saveCadExport('part.textcad', 'step', async () => new Blob(['STEP'])), 'part.step')
            })
        })
        assert.equal(anchor.download, 'part.step')
        assert.match(anchor.href, /^blob:/)
        assert.ok(clicked && removed)
    }
})
