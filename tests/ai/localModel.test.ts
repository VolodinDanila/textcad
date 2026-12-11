import assert from 'node:assert/strict'
import test from 'node:test'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ViteDevServer } from 'vite'
import { getLocalModelStatus, LocalModelError, normalizeLocalSource, requestLocalModelSource } from '../../server/localModelAdapter.ts'
import { textCadAiPlugin } from '../../server/textCadAiPlugin.ts'
import { requestAiEdit } from '../../src/ai/client.ts'

const source = '[textcad version=1 default-length=mm default-angle=deg]\n[let section [sketch plane=XY [profile [circle center=[0mm 0mm] radius=10mm]]]]\n[let body [extrude section length=20mm]]\n[root body]\n'

test('local protocol sends only the description, not cloud JSON schema or document context', async () => {
    const fetcher: typeof fetch = async (url, init) => {
        assert.equal(String(url), 'http://127.0.0.1:8765/generate')
        assert.deepEqual(JSON.parse(String(init?.body)), { message: 'цилиндр 20 на 20 мм' })
        return Response.json({ source: `\`\`\`textcad\n${source}\`\`\``, finish_reason: 'stop' })
    }
    assert.equal(await requestLocalModelSource('цилиндр 20 на 20 мм', undefined, fetcher), source)
})

test('truncated, empty and non-DSL generations cannot become a proposal', async () => {
    for (const body of [{ source, finish_reason: 'length' }, { source: '' }, { source: 'CREATE CUBE (20mm)' }]) {
        await assert.rejects(() => requestLocalModelSource('куб', undefined, async () => Response.json(body)), LocalModelError)
    }
    assert.throws(() => normalizeLocalSource(`Here is your code:\n${source}`), LocalModelError)
})

test('health is a separate lightweight check and never calls generation', async () => {
    const state = await getLocalModelStatus(undefined, async (url) => {
        assert.match(String(url), /\/health$/)
        return Response.json({ state: 'waiting_for_training', available: false })
    })
    assert.deepEqual(state, { state: 'waiting_for_training', available: false })
    assert.deepEqual(await getLocalModelStatus(undefined, async () => { throw Error('offline') }), { state: 'offline', available: false })
    assert.deepEqual(await getLocalModelStatus(undefined, async () => Response.json({ state: 'waiting_for_training', available: true })), { state: 'waiting_for_training', available: false })
})

type Handler = (request: IncomingMessage, response: ServerResponse, next: () => void) => Promise<void>

async function endpoint() {
    let handler: Handler | undefined
    const plugin = textCadAiPlugin({ provider: 'openai', agy: { command: 'agy', effort: 'low', timeoutMs: 120000 }, ollamaUrl: '', ollamaModel: '', geminiModel: '', openAiModel: '' })
    assert.equal(typeof plugin.configureServer, 'function')
    if (typeof plugin.configureServer === 'function') {
        await plugin.configureServer.call({} as never, { middlewares: { use: (fn: Handler) => { handler = fn } } } as unknown as ViteDevServer)
    }
    assert.ok(handler)
    return handler
}

async function post(handler: Handler, body: unknown) {
    const request = { url: '/api/assistant', method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)) } } as unknown as IncomingMessage
    let text = ''
    const response = { statusCode: 0, setHeader: () => undefined, end: (value: string) => { text = value } }
    await handler(request, response as unknown as ServerResponse, () => assert.fail('Unexpected fallthrough'))
    return { status: response.statusCode, body: JSON.parse(text) as { source?: string; error?: string; changed?: boolean } }
}

test('explicit local choice routes valid raw DSL through the existing proposal validator', async () => {
    const original = globalThis.fetch
    globalThis.fetch = async (url) => {
        assert.match(String(url), /^http:\/\/127\.0\.0\.1:8765\/generate$/)
        return Response.json({ source, finish_reason: 'stop' })
    }
    try {
        const reply = await post(await endpoint(), { backend: 'local', message: 'цилиндр', source: '', language: 'en' })
        assert.equal(reply.status, 200)
        assert.equal(reply.body.source, source)
        assert.equal(reply.body.changed, true)
    } finally { globalThis.fetch = original }
})

test('unavailable local model never falls back to the configured cloud provider', async () => {
    const original = globalThis.fetch
    let calls = 0
    globalThis.fetch = async (url) => {
        calls++
        assert.match(String(url), /127\.0\.0\.1:8765\/generate/)
        return Response.json({ error: 'training_incomplete' }, { status: 503 })
    }
    try {
        const reply = await post(await endpoint(), { backend: 'local', message: 'куб', source: '', language: 'en' })
        assert.equal(reply.status, 503)
        assert.match(reply.body.error ?? '', /training has not finished/)
        assert.equal(calls, 1)
    } finally { globalThis.fetch = original }
})

test('local proposals with invalid references, no root or a sketch root are rejected', async () => {
    const original = globalThis.fetch
    const handler = await endpoint()
    try {
        for (const text of [source.replace('[root body]', '[root missing]'), source.replace('[root body]', ''), source.replace('[root body]', '[root section]')]) {
            globalThis.fetch = async () => Response.json({ source: text, finish_reason: 'stop' })
            const reply = await post(handler, { backend: 'local', message: 'куб', source: '', language: 'ru' })
            assert.notEqual(reply.status, 200)
            assert.equal(reply.body.source, undefined)
        }
    } finally { globalThis.fetch = original }
})

test('unknown backend is rejected rather than silently selecting a provider', async () => {
    const original = globalThis.fetch
    globalThis.fetch = async () => assert.fail('No provider should be called')
    try { assert.equal((await post(await endpoint(), { backend: 'typo', message: 'куб', source: '' })).status, 400) }
    finally { globalThis.fetch = original }
})

test('browser client carries the selected backend without changing the source', async () => {
    const original = globalThis.fetch
    globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body))
        assert.equal(body.backend, 'local')
        assert.equal(body.source, source)
        return Response.json({ source, changed: false, message: 'Готово' })
    }
    try { await requestAiEdit({ backend: 'local', message: 'куб', source, diagnostics: [], history: [] }) }
    finally { globalThis.fetch = original }
})
