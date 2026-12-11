export type AssistantBackend = 'configured' | 'local'

export type LocalModelState = 'offline' | 'waiting_for_training' | 'training_failed' | 'ready' | 'loaded' | 'loading' | 'error'

export type AssistantProvidersStatus = {
    defaultBackend: AssistantBackend
    configuredProvider: string
    local: { state: LocalModelState; available: boolean; model?: string }
}
