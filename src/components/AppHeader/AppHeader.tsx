import { useEffect, useRef, useState } from 'react'
import { useLocale } from '../../i18n/localeContext'
import type { MessageKey } from '../../i18n/messages'
import type { ProjectionMode } from '../Viewport/cameraProjection'
import type { CadExportFormat } from '../../cad/exportCad'
import './AppHeader.css'

type MenuDefinition = {
    label: MessageKey
    items: Array<{
        id: string
        label: MessageKey
        shortcut?: string
        href?: string
        action?: 'new' | 'open' | 'save' | 'saveAs' | 'history' | 'triangulation' | 'grid' | 'axes' | 'exportStep' | 'exportStl' | ProjectionMode
    }>
}

const menus: MenuDefinition[] = [
    {
        label: 'File',
        items: [
            { id: 'new', label: 'New', shortcut: 'Ctrl+N', action: 'new' },
            { id: 'open', label: 'Open…', shortcut: 'Ctrl+O', action: 'open' },
            { id: 'save', label: 'Save', shortcut: 'Ctrl+S', action: 'save' },
            { id: 'save-as', label: 'Save As…', shortcut: 'Ctrl+Shift+S', action: 'saveAs' },
            { id: 'history', label: 'История версий…', action: 'history' },
            { id: 'export-step', label: 'Экспорт STEP…', action: 'exportStep' },
            { id: 'export-stl', label: 'Экспорт STL…', action: 'exportStl' },
        ],
    },
    {
        label: 'View',
        items: [
            { id: 'grid', label: 'Grid', action: 'grid' },
            { id: 'model-mesh', label: 'Сетка модели', action: 'triangulation' },
            { id: 'axes', label: 'Axes', action: 'axes' },
            { id: 'perspective', label: 'Перспективная', action: 'perspective' },
            { id: 'orthographic', label: 'Ортографическая', action: 'orthographic' },
        ],
    },
    {
        label: 'Settings',
        items: [],
    },
    {
        label: 'Help',
        items: [
            { id: 'quick-start', label: 'Quick start', href: 'https://github.com/VolodinDanila/textcad#readme' },
            { id: 'dsl', label: 'Справочник DSL', href: 'https://github.com/VolodinDanila/textcad/tree/master/docs/dsl' },
            { id: 'github', label: 'Репозиторий на GitHub', href: 'https://github.com/VolodinDanila/textcad' },
            { id: 'issues', label: 'Сообщить об ошибке', href: 'https://github.com/VolodinDanila/textcad/issues' },
        ],
    },
]

type AppHeaderProps = {
    documentName: string
    isDocumentDirty: boolean
    theme: 'dark' | 'light'
    isLeftPanelOpen: boolean
    isRightPanelOpen: boolean
    showTriangulation: boolean
    showGrid: boolean
    showAxes: boolean
    projection: ProjectionMode
    onProjectionChange: (mode: ProjectionMode) => void
    onToggleGrid: () => void
    onToggleAxes: () => void
    canShowTriangulation: boolean
    onToggleTriangulation: () => void
    onToggleTheme: () => void
    onToggleLeftPanel: () => void
    onToggleRightPanel: () => void
    onNewDocument: () => void
    onOpenDocument: () => void | Promise<void>
    onSaveDocument: () => void | Promise<void>
    onSaveDocumentAs: () => void | Promise<void>
    canExport: boolean
    isExporting: boolean
    onExport: (format: CadExportFormat) => Promise<void>
    onOpenHistory: () => void
}

function AppHeader({
    documentName,
    isDocumentDirty,
    theme,
    isLeftPanelOpen,
    isRightPanelOpen,
    showTriangulation,
    showGrid,
    showAxes,
    projection,
    onProjectionChange,
    onToggleGrid,
    onToggleAxes,
    canShowTriangulation,
    onToggleTriangulation,
    onToggleTheme,
    onToggleLeftPanel,
    onToggleRightPanel,
    onNewDocument,
    onOpenDocument,
    onSaveDocument,
    onSaveDocumentAs,
    canExport,
    isExporting,
    onExport,
    onOpenHistory,
}: AppHeaderProps) {
    const { locale, setLocale, t } = useLocale()
    const [openMenu, setOpenMenu] = useState<string | null>(null)
    const headerRef = useRef<HTMLElement>(null)
    const menuActions = {
        new: onNewDocument,
        open: onOpenDocument,
        save: onSaveDocument,
        saveAs: onSaveDocumentAs,
        history: onOpenHistory,
        exportStep: () => onExport('step'),
        exportStl: () => onExport('stl'),
        triangulation: onToggleTriangulation,
        grid: onToggleGrid,
        axes: onToggleAxes,
        perspective: () => onProjectionChange('perspective'),
        orthographic: () => onProjectionChange('orthographic'),
    }

    useEffect(() => {
        const handlePointerDown = (event: PointerEvent) => {
            if (!headerRef.current?.contains(event.target as Node)) {
                setOpenMenu(null)
            }
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpenMenu(null)
                return
            }

            if (!event.ctrlKey && !event.metaKey) return

            const key = event.key.toLowerCase()
            const action = key === 'n'
                ? onNewDocument
                : key === 'o'
                    ? onOpenDocument
                    : key === 's' && event.shiftKey
                        ? onSaveDocumentAs
                        : key === 's'
                            ? onSaveDocument
                            : null
            if (!action) return

            event.preventDefault()
            setOpenMenu(null)
            void action()
        }

        window.addEventListener('pointerdown', handlePointerDown)
        window.addEventListener('keydown', handleKeyDown)

        return () => {
            window.removeEventListener('pointerdown', handlePointerDown)
            window.removeEventListener('keydown', handleKeyDown)
        }
    }, [onNewDocument, onOpenDocument, onSaveDocument, onSaveDocumentAs])

    return (
        <header ref={headerRef} className="app-header">
            <div className="app-header__left">
                <div className="app-header__brand">{t('brand')}</div>

                <nav className="app-header__nav" aria-label={t('Главное меню')}>
                    {menus.map((menu) => {
                        const isOpen = openMenu === menu.label

                        return (
                            <div className="app-header__menu" key={menu.label}>
                                <button
                                    className="app-header__menu-trigger"
                                    type="button"
                                    aria-haspopup={menu.label === 'Settings' ? 'dialog' : 'menu'}
                                    aria-expanded={isOpen}
                                    onClick={() => {
                                        setOpenMenu(isOpen ? null : menu.label)
                                    }}
                                >
                                    {t(menu.label)}
                                </button>

                                {isOpen && (
                                    <div
                                        className="app-header__dropdown"
                                        role={menu.label === 'Settings' ? 'dialog' : 'menu'}
                                        aria-label={t(menu.label)}
                                    >
                                        {menu.label === 'Settings' ? (
                                            <div className="app-header__settings">
                                                <label className="app-header__setting">
                                                    <span>{t('Тема интерфейса')}</span>
                                                    <select value={theme} onChange={(event) => {
                                                        if (event.target.value !== theme) onToggleTheme()
                                                    }}>
                                                        <option value="dark">{t('Тёмная тема')}</option>
                                                        <option value="light">{t('Светлая тема')}</option>
                                                    </select>
                                                </label>
                                                <label className="app-header__setting">
                                                    <span>{t('Язык интерфейса')}</span>
                                                    <select value={locale} onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'ru')}>
                                                        <option value="ru">Русский</option>
                                                        <option value="en">English</option>
                                                    </select>
                                                </label>
                                            </div>
                                        ) : menu.items.map((item) => {
                                            if (item.href) return (
                                                <a className="app-header__dropdown-item" role="menuitem"
                                                    key={item.id} href={item.href} target="_blank" rel="noopener noreferrer"
                                                    onClick={() => setOpenMenu(null)}>
                                                    <span>{t(item.label)}</span>
                                                    <span className="app-header__external" aria-hidden="true">↗</span>
                                                </a>
                                            )
                                            const action = item.action
                                                ? menuActions[item.action]
                                                : undefined
                                            const isMeshToggle = item.action === 'triangulation'
                                            const isExport = item.action === 'exportStep' || item.action === 'exportStl'
                                            const isProjection = item.action === 'perspective' || item.action === 'orthographic'
                                            const checked = item.action === 'grid' ? showGrid
                                                : item.action === 'axes' ? showAxes
                                                    : isMeshToggle ? showTriangulation
                                                        : isProjection ? projection === item.action : undefined

                                            return (
                                                <div key={item.id}>
                                                    {item.action === 'perspective' && (
                                                        <div className="app-header__menu-heading">{t('Projection')}</div>
                                                    )}
                                                    <button
                                                        className="app-header__dropdown-item"
                                                        type="button"
                                                        role={isProjection ? 'menuitemradio' : checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                                                        aria-checked={checked}
                                                        disabled={!action || (isMeshToggle && !canShowTriangulation) || (isExport && (!canExport || isExporting))}
                                                        title={isExport
                                                            ? t(isExporting ? 'Экспорт модели…' : canExport
                                                                ? 'Все опубликованные тела, размеры в миллиметрах'
                                                                : 'Экспорт доступен после успешного построения текущего кода')
                                                            : isMeshToggle
                                                            ? t(showTriangulation ? 'Скрыть сетку модели' : 'Показать сетку модели')
                                                            : action ? undefined : t('Пока недоступно')}
                                                        onClick={() => {
                                                            if (!action) return
                                                            setOpenMenu(null)
                                                            void action()
                                                        }}
                                                    >
                                                        <span className="app-header__menu-item-label">
                                                            {t(item.label, { brand: t('brand') })}
                                                        </span>
                                                        {item.shortcut && (
                                                            <span className="app-header__placeholder" aria-hidden="true">
                                                                {item.shortcut}
                                                            </span>
                                                        )}
                                                    </button>
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </nav>
            </div>

            <div
                className="app-header__document"
                title={isDocumentDirty
                    ? `${documentName} · ${t('Есть несохранённые изменения')}`
                    : documentName}
            >
                {documentName}
                <span
                    className="app-header__document-dot"
                    data-dirty={isDocumentDirty || undefined}
                    aria-hidden="true"
                />
            </div>

            <div className="app-header__right">
                <button
                    className="app-header__panel-toggle"
                    type="button"
                    aria-label={t(isLeftPanelOpen
                        ? 'Закрыть дерево модели'
                        : 'Открыть дерево модели')}
                    aria-pressed={isLeftPanelOpen}
                    title={t(isLeftPanelOpen
                        ? 'Закрыть дерево модели'
                        : 'Открыть дерево модели')}
                    onClick={onToggleLeftPanel}
                >
                    ☷
                </button>
                <button
                    className="app-header__panel-toggle"
                    type="button"
                    aria-label={t(isRightPanelOpen
                        ? 'Закрыть панель Source'
                        : 'Открыть панель Source')}
                    aria-pressed={isRightPanelOpen}
                    title={t(isRightPanelOpen
                        ? 'Закрыть панель Source'
                        : 'Открыть панель Source')}
                    onClick={onToggleRightPanel}
                >
                    &lt;/&gt;
                </button>
            </div>
        </header>
    )
}

export default AppHeader
