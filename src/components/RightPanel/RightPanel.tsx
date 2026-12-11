import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { getAssistantProviders, requestAiEdit, type AiChatHistoryItem, type AiEditProposal } from '../../ai/client'
import type { AssistantBackend, AssistantProvidersStatus } from '../../ai/providers'
import { buildLineDiff } from '../../ai/diff'
import { plainCubeRequestError } from '../../ai/geometryChecks'
import type { Diagnostic } from '../../dsl'
import type { HistoryVersion } from '../../files/documentHistory'
import HistoryPanel from './HistoryPanel'
import { useLocale } from '../../i18n/localeContext'
import { localizeText } from '../../i18n/messages'
import { localizeDiagnostic, localizeStatus } from '../../i18n/diagnostics'
import './RightPanel.css'

export type PanelTab = 'chat' | 'source' | 'history'

type RightPanelProps = {
    documentName: string
    source: string
    diagnostics: Diagnostic[]
    sourceState: 'building' | 'synced' | 'error'
    width: number
    activeTab: PanelTab
    onTabChange: (tab: PanelTab) => void
    history: { versions: HistoryVersion[]; loading: boolean; error: string }
    onCheckpoint: () => Promise<boolean>
    onRestoreVersion: (version: HistoryVersion) => Promise<boolean>
    onSourceChange: (source: string, reason?: 'edit' | 'ai') => void
    onValidateProposal: (source: string, request?: string) => Promise<Diagnostic[]>
    onClose: () => void
}

type ChatMessage = AiChatHistoryItem & {
    id: number
    system?: boolean
}

type PendingProposal = AiEditProposal & {
    baseSource: string
    request: string
}

const SOURCE_STATUS = {
    building: 'Пересчёт модели...',
    synced: 'Синхронизировано с моделью',
    error: 'Есть ошибки · показана последняя модель',
} as const

const LOCAL_MODEL_STATUS = {
    offline: 'Локальная модель не подключена',
    waiting_for_training: 'Обучение ещё не завершено',
    training_failed: 'Обучение завершилось ошибкой',
    ready: 'Готова к запуску',
    loaded: 'Готова',
    loading: 'Модель загружается…',
    error: 'Ошибка локальной модели',
} as const

function RightPanel({
    documentName,
    source,
    diagnostics,
    sourceState,
    width,
    onSourceChange,
    onValidateProposal,
    onClose,
    activeTab,
    onTabChange,
    history,
    onCheckpoint,
    onRestoreVersion,
}: RightPanelProps) {
    const { locale, t } = useLocale()
    const [messages, setMessages] = useState<ChatMessage[]>([])
    const [prompt, setPrompt] = useState('')
    const [pendingProposal, setPendingProposal] = useState<PendingProposal | null>(null)
    const [isSending, setIsSending] = useState(false)
    const [isApplying, setIsApplying] = useState(false)
    const [chatError, setChatError] = useState('')
    const [backend, setBackend] = useState<AssistantBackend>('configured')
    const [providers, setProviders] = useState<AssistantProvidersStatus | null>(null)
    const [providerStatusFailed, setProviderStatusFailed] = useState(false)
    const backendChosen = useRef(false)
    const editorRef = useRef<HTMLTextAreaElement>(null)
    const sourceRef = useRef(source)
    const nextMessageId = useRef(1)

    useEffect(() => {
        sourceRef.current = source
    }, [source])

    useEffect(() => {
        const controller = new AbortController()
        let cancelled = false
        let fetching = false
        const refresh = async () => {
            if (fetching) return
            fetching = true
            try {
                const status = await getAssistantProviders(controller.signal)
                if (!cancelled) {
                    setProviders(status)
                    setProviderStatusFailed(false)
                    if (!backendChosen.current || status.configuredProvider === 'local') setBackend(status.defaultBackend)
                }
            } catch {
                if (!cancelled) setProviderStatusFailed(true)
            } finally { fetching = false }
        }
        void refresh()
        const timer = window.setInterval(() => { void refresh() }, 5000)
        return () => { cancelled = true; controller.abort(); window.clearInterval(timer) }
    }, [])

    const localMode = backend === 'local' || providers?.configuredProvider === 'local'
    const localAvailable = !providerStatusFailed && providers?.local.available === true
    const localStatus = providerStatusFailed ? LOCAL_MODEL_STATUS.offline
        : providers ? LOCAL_MODEL_STATUS[providers.local.state] : 'Проверка подключения…'

    const changeBackend = (value: AssistantBackend) => {
        backendChosen.current = true
        setBackend(value)
        setPendingProposal(null)
        setChatError('')
    }

    const proposalDiff = useMemo(() => (
        pendingProposal
            ? buildLineDiff(pendingProposal.baseSource, pendingProposal.source)
            : []
    ), [pendingProposal])

    const selectDiagnostic = (diagnostic: Diagnostic) => {
        const editor = editorRef.current
        if (!editor) return

        editor.focus()
        editor.setSelectionRange(
            diagnostic.sourceSpan.start.offset,
            Math.max(
                diagnostic.sourceSpan.start.offset + 1,
                diagnostic.sourceSpan.end.offset,
            ),
        )
    }

    const addMessage = (role: ChatMessage['role'], text: string, system = false) => {
        const message = { id: nextMessageId.current, role, text, system }
        nextMessageId.current += 1
        setMessages((current) => [...current, message])
    }

    const sendMessage = async () => {
        const message = prompt.trim()
        if (!message || isSending || isApplying || (localMode && !localAvailable)) return
        const requestError = plainCubeRequestError(message)
        if (requestError) { setChatError(requestError); return }

        const baseSource = sourceRef.current
        const history = messages.map(({ role, text }) => ({ role, text }))
        addMessage('user', message)
        setPrompt('')
        setPendingProposal(null)
        setChatError('')
        setIsSending(true)

        try {
            const proposal = await requestAiEdit({
                backend,
                message,
                source: baseSource,
                diagnostics,
                history,
                language: locale,
            })
            if (!proposal.changed) { addMessage('assistant', proposal.message); return }
            if (sourceRef.current !== baseSource) {
                setChatError('Документ изменился, пока ИИ отвечал. Отправьте запрос ещё раз.')
                return
            }

            const proposalDiagnostics = await onValidateProposal(proposal.source, message)
            if (proposalDiagnostics.length > 0) {
                const first = proposalDiagnostics[0]
                setChatError(
                    `Предложение не прошло проверку: ${first.code} · ${first.sourceSpan.start.line}:${first.sourceSpan.start.column} · ${first.message}`,
                )
                return
            }

            addMessage('assistant', proposal.message)
            setPendingProposal({ ...proposal, baseSource, request: message })
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'ИИ-помощник сейчас недоступен.')
        } finally {
            setIsSending(false)
        }
    }

    const submitMessage = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void sendMessage()
    }

    const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            void sendMessage()
        }
    }

    const applyProposal = async () => {
        if (!pendingProposal || isApplying || isSending) return
        if (sourceRef.current !== pendingProposal.baseSource) {
            setPendingProposal(null)
            setChatError('Документ уже изменился. Попросите ИИ подготовить предложение заново.')
            return
        }

        setIsApplying(true)
        try {
            const originalRequest = pendingProposal.request ?? [...messages].reverse().find((m) => m.role === 'user')?.text ?? ''
            const checked = await onValidateProposal(pendingProposal.source, originalRequest)
            if (checked.length) {
                const first = checked[0]
                setPendingProposal(null)
                setChatError(`Предложение не прошло проверку: ${first.code} · ${first.sourceSpan.start.line}:${first.sourceSpan.start.column} · ${first.message}`)
                return
            }
            if (sourceRef.current !== pendingProposal.baseSource) {
                setPendingProposal(null)
                setChatError('Документ уже изменился. Попросите ИИ подготовить предложение заново.')
                return
            }
            onSourceChange(pendingProposal.source, 'ai')
            setPendingProposal(null)
            setChatError('')
            addMessage('assistant', 'Изменения применены к Source. Сохраните файл, когда будете готовы.', true)
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'Не удалось проверить предложение ИИ.')
        } finally { setIsApplying(false) }
    }

    const rejectProposal = () => {
        setPendingProposal(null)
        setChatError('')
        addMessage('assistant', 'Предложение отклонено, документ не изменён.', true)
    }

    const displayedState = activeTab === 'chat'
        ? (isSending || isApplying ? 'building' : chatError ? 'error' : localMode && !localAvailable ? 'building' : 'synced')
        : sourceState
    const displayedStatus = activeTab === 'chat'
        ? (isApplying ? 'Проверка геометрии…' : isSending ? 'ИИ готовит предложение...' : chatError ? 'Нужна проверка' : localMode ? localStatus : 'ИИ-помощник готов')
        : SOURCE_STATUS[sourceState]
    const validationPrefix = 'Предложение не прошло проверку: '
    const displayedChatError = chatError.startsWith(validationPrefix)
        ? t('Предложение не прошло проверку: {detail}', { detail: localizeStatus(chatError.slice(validationPrefix.length), locale) })
        : localizeText(chatError, locale)

    return (
        <aside
            className="right-panel"
            aria-label={t('Боковая панель')}
            style={{ width, flexBasis: width }}
        >
            <div className="right-panel__header">
                <div className="right-panel__tabs" role="tablist">
                    <button
                        className="right-panel__tab"
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'chat'}
                        onClick={() => onTabChange('chat')}
                    >
                        {t('Chat')}
                    </button>

                    <button
                        className="right-panel__tab"
                        type="button"
                        role="tab"
                        aria-selected={activeTab === 'source'}
                        onClick={() => onTabChange('source')}
                    >
                        {t('Source')}
                    </button>
                    <button className="right-panel__tab" type="button" role="tab"
                        aria-selected={activeTab === 'history'} onClick={() => onTabChange('history')}>
                        {t('История')}
                    </button>
                </div>

                <button
                    className="right-panel__close"
                    type="button"
                    aria-label={t('Закрыть панель')}
                    title={t('Закрыть панель')}
                    onClick={onClose}
                >
                    ×
                </button>
            </div>

            {activeTab === 'history' ? (
                <HistoryPanel source={source} versions={history.versions} loading={history.loading}
                    error={history.error} onCheckpoint={onCheckpoint} onRestore={onRestoreVersion} />
            ) : activeTab === 'source' ? (
                <div
                    className="right-panel__content right-panel__content--source"
                    role="tabpanel"
                    aria-label={t('Source')}
                >
                    <textarea
                        ref={editorRef}
                        className="right-panel__source-editor"
                        value={source}
                        aria-label={t('Исходный код TextCAD')}
                        spellCheck={false}
                        onChange={(event) => onSourceChange(event.target.value)}
                    />

                    {diagnostics.length > 0 && (
                        <div
                            className="right-panel__diagnostics"
                            aria-label={t('Ошибки документа')}
                            aria-live="polite"
                        >
                            {diagnostics.map((diagnostic, index) => (
                                <button
                                    className="right-panel__diagnostic"
                                    type="button"
                                    key={`${diagnostic.code}-${diagnostic.sourceSpan.start.offset}-${index}`}
                                    onClick={() => selectDiagnostic(diagnostic)}
                                >
                                    <span className="right-panel__diagnostic-meta">
                                        {diagnostic.code}
                                        {' · '}
                                        {diagnostic.sourceSpan.start.line}:{diagnostic.sourceSpan.start.column}
                                    </span>
                                    <span className="right-panel__diagnostic-message">
                                        {localizeDiagnostic(diagnostic, locale)}
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            ) : (
                <div
                    className="right-panel__content right-panel__content--chat"
                    role="tabpanel"
                    aria-label={t('Chat')}
                >
                    <div className="right-panel__model-selector">
                        <label>
                            <span>{t('ИИ-помощник')}</span>
                            <select aria-label={t('Выбор ИИ-помощника')} value={backend} disabled={isSending || isApplying}
                                onChange={(event) => changeBackend(event.target.value as AssistantBackend)}>
                                {providers?.configuredProvider !== 'local' && <option value="configured">{t('Основной помощник')}</option>}
                                <option value="local">{t('Локальная TextCAD')}</option>
                            </select>
                        </label>
                        {localMode && <>
                            <span className="right-panel__model-status" role="status" data-ready={localAvailable}>{t(localStatus)}</span>
                            <span className="right-panel__model-hint">{t('Опишите всю деталь с размерами. Модель предложит новый вариант вместо текущего.')}</span>
                        </>}
                    </div>
                    <div className="right-panel__chat-messages" aria-live="polite">
                        {messages.length === 0 && (
                            <div className="right-panel__empty">
                                <span className="right-panel__empty-icon" aria-hidden="true">✦</span>
                                <strong>{t('brand')} · {t('Помощник')}</strong>
                                <span>
                                    {localMode
                                        ? t('Опишите всю деталь с размерами. Модель предложит новый вариант вместо текущего.')
                                        : t('Опишите изменение в {name}. ИИ предложит новый Source, но применит его только после вашей проверки.', { name: documentName })}
                                </span>
                            </div>
                        )}

                        {messages.map((message) => (
                            <div
                                className={`right-panel__message right-panel__message--${message.role}`}
                                key={message.id}
                            >
                                <span className="right-panel__message-author">
                                    {t(message.role === 'user' ? 'Вы' : 'ИИ')}
                                </span>
                                <p>{message.system ? localizeText(message.text, locale) : message.text}</p>
                            </div>
                        ))}

                        {isSending && (
                            <div className="right-panel__thinking">
                                <span />
                                <span />
                                <span />
                            </div>
                        )}

                        {chatError && (
                            <div className="right-panel__chat-error" role="alert">
                                {displayedChatError}
                            </div>
                        )}
                    </div>

                    {pendingProposal && (
                        <section className="right-panel__proposal" aria-label={t('Предложение ИИ')}>
                            <div className="right-panel__proposal-header">
                                <strong>{t('Геометрия построена')}</strong>
                                <span>{t('Source ещё не изменён')}</span>
                            </div>
                            <div className="right-panel__diff" aria-label={t('Сравнение исходного кода')}>
                                {proposalDiff.map((line, index) => (
                                    <div
                                        className="right-panel__diff-line"
                                        data-kind={line.kind}
                                        key={`${line.kind}-${line.oldLine}-${line.newLine}-${index}`}
                                    >
                                        <span className="right-panel__diff-marker" aria-hidden="true">
                                            {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}
                                        </span>
                                        <code>{line.text || ' '}</code>
                                    </div>
                                ))}
                            </div>
                            <div className="right-panel__proposal-actions">
                                <button type="button" disabled={isApplying} onClick={rejectProposal}>{t('Отклонить')}</button>
                                <button type="button" data-primary disabled={isApplying} onClick={() => { void applyProposal() }}>{t('Применить')}</button>
                            </div>
                        </section>
                    )}

                    <form className="right-panel__composer" onSubmit={submitMessage}>
                        <textarea
                            value={prompt}
                            rows={3}
                            aria-label={t('Сообщение ИИ-помощнику')}
                            placeholder={localMode ? t('Например: пластина 60×40 мм, толщина 5 мм') : t('Например: сделай корпус выше на 5 мм')}
                            disabled={isSending || isApplying}
                            onChange={(event) => setPrompt(event.target.value)}
                            onKeyDown={handleComposerKeyDown}
                        />
                        <div className="right-panel__composer-footer">
                            <span>{t('Enter — отправить · Shift+Enter — строка')}</span>
                            <button type="submit" disabled={isSending || isApplying || prompt.trim().length === 0 || (localMode && !localAvailable)}>
                                {t('Отправить')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            <div className="right-panel__status" data-state={displayedState}>
                <span className="right-panel__status-dot" aria-hidden="true" />
                <span>{t(displayedStatus)}</span>
            </div>
        </aside>
    )
}

export default RightPanel
