import type { AssistantProvidersStatus, LocalModelState } from '../src/ai/providers.ts'

export const DEFAULT_LOCAL_MODEL_URL = 'http://127.0.0.1:8765'

export class LocalModelError extends Error {
    status: number
    constructor(message: string, status = 503) {
        super(message)
        this.name = 'LocalModelError'
        this.status = status
    }
}

const ERRORS: Record<string, string> = {
    training_incomplete: 'Обучение локальной модели ещё не завершено.',
    training_failed: 'Последнее обучение локальной модели завершилось ошибкой.',
    wrong_model: 'Обученный адаптер относится к другой базовой модели.',
    model_not_configured: 'Не найдены файлы локальной модели. Проверьте local-model.json.',
    busy: 'Локальная модель занята. Повторите запрос немного позже.',
    input_too_long: 'Описание слишком длинное для локальной модели. Сократите его.',
    empty_generation: 'Локальная модель вернула пустой ответ.',
    model_load_failed: 'Не удалось загрузить локальную модель. Проверьте окно её сервера.',
    generation_failed: 'Локальная модель не смогла выполнить запрос.',
    invalid_request: 'Введите описание детали.',
}

function endpoint(baseUrl: string, route: string) {
    return new URL(route, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString()
}

export async function getLocalModelStatus(
    baseUrl = DEFAULT_LOCAL_MODEL_URL,
    fetcher: typeof fetch = fetch,
): Promise<AssistantProvidersStatus['local']> {
    try {
        const response = await fetcher(endpoint(baseUrl, 'health'), { signal: AbortSignal.timeout(1500) })
        if (!response.ok) return { state: 'offline', available: false }
        const body = await response.json() as { state?: unknown; available?: unknown; model?: unknown }
        const states: LocalModelState[] = ['waiting_for_training', 'training_failed', 'ready', 'loaded', 'loading', 'error']
        if (!states.includes(body.state as LocalModelState)) return { state: 'offline', available: false }
        const state = body.state as LocalModelState
        return {
            state,
            available: (state === 'ready' || state === 'loaded') && body.available === true,
            ...(typeof body.model === 'string' ? { model: body.model.slice(0, 120) } : {}),
        }
    } catch { return { state: 'offline', available: false } }
}

export function normalizeLocalSource(text: string): string {
    let source = text.trim().replace(/^\uFEFF/, '')
    const fence = source.match(/^```(?:textcad|text|lisp)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i)
    if (fence) source = fence[1].trim()
    if (!source.startsWith('[textcad ') || source.length > 200_000) {
        throw new LocalModelError('Локальная модель вернула некорректный код TextCAD.', 502)
    }
    return `${source}\n`
}

export async function requestLocalModelSource(
    message: string,
    baseUrl = DEFAULT_LOCAL_MODEL_URL,
    fetcher: typeof fetch = fetch,
): Promise<string> {
    let response: Response
    try {
        response = await fetcher(endpoint(baseUrl, 'generate'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            // This model was trained on description -> complete DSL, not JSON edit envelopes.
            body: JSON.stringify({ message }), signal: AbortSignal.timeout(180_000),
        })
    } catch (error) {
        throw new LocalModelError(error instanceof Error && error.name === 'TimeoutError'
            ? 'Локальная модель не успела ответить за 3 минуты.'
            : 'Сервер локальной модели не запущен. Запустите npm run local-model.',
        )
    }
    let body: { source?: unknown; error?: unknown; finish_reason?: unknown }
    try { body = await response.json() as typeof body }
    catch { throw new LocalModelError('Сервер локальной модели вернул некорректный ответ.', 502) }
    if (!response.ok) {
        throw new LocalModelError(typeof body.error === 'string' && ERRORS[body.error]
            ? ERRORS[body.error] : 'Сервер локальной модели вернул ошибку.', response.status === 400 ? 400 : 503)
    }
    if (body.finish_reason === 'length') {
        throw new LocalModelError('Ответ локальной модели оборвался. Попробуйте более простую деталь.', 502)
    }
    if (typeof body.source !== 'string' || !body.source.trim()) throw new LocalModelError(ERRORS.empty_generation, 502)
    return normalizeLocalSource(body.source)
}
