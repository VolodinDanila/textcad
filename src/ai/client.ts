import type { Diagnostic } from '../dsl/index.ts'
import { localizeText, type Locale } from '../i18n/messages.ts'
import type { AssistantBackend, AssistantProvidersStatus } from './providers.ts'

export type AiChatHistoryItem = {
    role: 'user' | 'assistant'
    text: string
}

export type AiEditProposal = {
    message: string
    source: string
    changed: boolean
}

type RequestAiEditOptions = {
    backend?: AssistantBackend
    message: string
    source: string
    diagnostics: Diagnostic[]
    history: AiChatHistoryItem[]
    signal?: AbortSignal
    language?: Locale
}

function formatDiagnostic(diagnostic: Diagnostic) {
    const { line, column } = diagnostic.sourceSpan.start
    return `${diagnostic.code} at ${line}:${column}: ${diagnostic.message}`
}

export async function requestAiEdit({
    backend = 'configured',
    message,
    source,
    diagnostics,
    history,
    signal,
    language = 'ru',
}: RequestAiEditOptions): Promise<AiEditProposal> {
    const response = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            backend,
            message,
            source,
            diagnostics: diagnostics.map(formatDiagnostic),
            history: history.slice(-8),
            language,
        }),
        signal,
    })

    const body = await response.json() as Partial<AiEditProposal> & { error?: string }
    if (!response.ok) {
        throw new Error(localizeText(body.error || 'ИИ-помощник сейчас недоступен.', language))
    }
    if (
        typeof body.message !== 'string'
        || typeof body.source !== 'string'
        || typeof body.changed !== 'boolean'
    ) {
        throw new Error(localizeText('ИИ-помощник вернул некорректный ответ.', language))
    }

    return {
        message: body.message,
        source: body.source,
        changed: body.changed,
    }
}

export async function getAssistantProviders(signal?: AbortSignal): Promise<AssistantProvidersStatus> {
    const response = await fetch('/api/assistant/providers', {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000),
    })
    if (!response.ok) throw new Error('Assistant status unavailable')
    const body = await response.json() as AssistantProvidersStatus
    if (!['configured', 'local'].includes(body.defaultBackend)
        || typeof body.configuredProvider !== 'string'
        || !body.local || typeof body.local.available !== 'boolean'
        || !['offline', 'waiting_for_training', 'training_failed', 'ready', 'loaded', 'loading', 'error'].includes(body.local.state)) {
        throw new Error('Invalid assistant status')
    }
    return body
}
