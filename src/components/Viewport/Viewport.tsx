import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createAdaptiveGrid } from './adaptiveGrid.ts'
import { cameraViewHeight, changeCameraProjection, fitCameraToSphere, resizeCamera, type ProjectionMode, type ViewportCamera } from './cameraProjection.ts'
import { formatGridSpacing } from './gridScale.ts'
import { useLocale } from '../../i18n/localeContext'
import { countNoun } from '../../i18n/messages'
import { localizeStatus } from '../../i18n/diagnostics'
import type { CadMesh } from '../../cad/meshCadModel'
import { createSelectionGesture, meshTarget, sameTarget, type ModelBodyInfo, type ModelTarget } from '../../cad/modelSelection'
import type { SketchLines } from '../../cad/meshCadSketches'
import { applyBodyVisibility, visibleBodyRanges, visibleSelectionRanges } from '../../cad/modelVisibility'
import { createModelHighlight } from './modelHighlight'
import { createSketchDisplay } from './sketchDisplay'
import { sceneBoundingSphere } from './sceneBounds'
import WireframeIcon from '../WireframeIcon'
import './Viewport.css'

export type ViewportStatus = {
    level: 'INFO' | 'WARN' | 'ERROR'
    text: string
}

type ViewportProps = {
    mesh: CadMesh | null
    sketches: SketchLines[]
    visibleNodes: ReadonlySet<string>
    status: ViewportStatus
    theme: 'dark' | 'light'
    projection: ProjectionMode
    showGrid: boolean
    showAxes: boolean
    showTriangulation: boolean
    onToggleTriangulation: () => void
    bodies: ModelBodyInfo[]
    selection: ModelTarget | null
    hovered: ModelTarget | null
    onSelect: (target: ModelTarget | null) => void
    onHover: (target: ModelTarget | null) => void
}

type CursorPosition = {
    x: number
    y: number
    z: number
}

function Viewport({ mesh, sketches, visibleNodes, status, theme, projection, showGrid, showAxes, showTriangulation, onToggleTriangulation, bodies, selection, hovered, onSelect, onHover }: ViewportProps) {
    const { locale, t, number } = useLocale()
    const containerRef = useRef<HTMLDivElement>(null)
    const sceneRef = useRef<THREE.Scene | null>(null)
    const gridRef = useRef<ReturnType<typeof createAdaptiveGrid> | null>(null)
    const modelRef = useRef<THREE.Mesh | null>(null)
    const sketchDisplaysRef = useRef<ReturnType<typeof createSketchDisplay>[]>([])
    const visibleNodesRef = useRef(visibleNodes)
    const triangulationRef = useRef<{
        overlay: THREE.Mesh
        surface: THREE.MeshStandardMaterial
    } | null>(null)
    const renderedMeshRef = useRef<CadMesh | null>(null)
    const highlightsRef = useRef<{
        selected: ReturnType<typeof createModelHighlight>
        hovered: ReturnType<typeof createModelHighlight>
    } | null>(null)
    const handlersRef = useRef({ onSelect, onHover })
    useLayoutEffect(() => {
        handlersRef.current = { onSelect, onHover }
        visibleNodesRef.current = visibleNodes
    }, [onSelect, onHover, visibleNodes])
    const cameraRef = useRef<ViewportCamera | null>(null)
    const changeProjectionRef = useRef<((mode: ProjectionMode) => void) | null>(null)
    const controlsRef = useRef<OrbitControls | null>(null)
    const modelRadiusRef = useRef(40)
    const [gridStep, setGridStep] = useState<number | null>(null)
    const [cursorPosition, setCursorPosition] = useState<CursorPosition | null>(null)

    const bodyCount = mesh ? visibleBodyRanges(mesh, visibleNodes).reduce((count, body) => count + (body.solidCount ?? 1), 0) : 0
    const statusText = localizeStatus(status.text, locale)

    useEffect(() => {
        const container = containerRef.current

        if (!container) {
            return
        }

        const isLightTheme = theme === 'light'
        const palette = isLightTheme
            ? {
                background: 0xf2f4f7,
                grid: 0x7b8797,
                xAxis: 0xc76974,
                yAxis: 0x4f9870,
                zAxis: 0x5f78bd,
            }
            : {
                background: 0x202020,
                grid: 0x8b95a5,
                xAxis: 0xf24040,
                yAxis: 0x40d959,
                zAxis: 0x4488ff,
            }

        const scene = new THREE.Scene()
        scene.background = new THREE.Color(palette.background)

        sceneRef.current = scene

        const width = Math.max(container.clientWidth, 1)
        const height = Math.max(container.clientHeight, 1)

        let camera: ViewportCamera = new THREE.PerspectiveCamera(
            50,
            width / height,
            0.1,
            10000,
        )

        camera.up.set(0, 0, 1)
        camera.position.set(80, -80, 60)
        cameraRef.current = camera

        const renderer = new THREE.WebGLRenderer({
            antialias: true,
        })

        renderer.setPixelRatio(window.devicePixelRatio)
        renderer.setSize(width, height)

        container.appendChild(renderer.domElement)

        const grid = createAdaptiveGrid(palette)
        gridRef.current = grid
        scene.add(grid.group)

        const ambientLight = new THREE.AmbientLight(
            0xffffff,
            isLightTheme ? 1.9 : 1.5,
        )
        scene.add(ambientLight)

        const directionalLight = new THREE.DirectionalLight(0xffffff, 2)
        directionalLight.position.set(50, -50, 100)
        scene.add(directionalLight)

        const controls = new OrbitControls<ViewportCamera>(
            camera,
            renderer.domElement,
        )

        controls.enableDamping = true
        controls.target.set(0, 0, 0)
        controls.maxDistance = 1500
        controlsRef.current = controls
        changeProjectionRef.current = (mode) => {
            camera = changeCameraProjection(camera, mode, controls.target)
            cameraRef.current = camera
            controls.object = camera
            // Orthographic zoom-out can require a larger orbit distance on return.
            controls.maxDistance = Math.max(controls.maxDistance, camera.position.distanceTo(controls.target) * 5)
            controls.update()
            handleCameraChange()
        }

        // Surface coordinates have priority. Otherwise, intersect the XY plane at Z = 0.
        const raycaster = new THREE.Raycaster()
        const pointer = new THREE.Vector2()
        const xyPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0)
        const planePoint = new THREE.Vector3()

        const gesture = createSelectionGesture()
        let pendingPointer: PointerEvent | null = null
        let lastPointer: PointerEvent | null = null
        const pick = (event: PointerEvent) => {
            const rect = renderer.domElement.getBoundingClientRect()
            if (rect.width === 0 || rect.height === 0 || event.clientX < rect.left || event.clientX > rect.right
                || event.clientY < rect.top || event.clientY > rect.bottom) return null

            pointer.set(
                ((event.clientX - rect.left) / rect.width) * 2 - 1,
                -((event.clientY - rect.top) / rect.height) * 2 + 1,
            )

            camera.updateMatrixWorld()
            raycaster.setFromCamera(pointer, camera)

            const model = modelRef.current
            const bodyHit = model?.visible
                ? raycaster.intersectObject(model, false)[0]
                : undefined
            raycaster.params.Line.threshold = cameraViewHeight(camera, controls.target) / rect.height * 5
            const sketchHit = raycaster.intersectObjects(sketchDisplaysRef.current
                .filter(({ lines }) => lines.visible && visibleNodesRef.current.has(String(lines.userData.nodeId)))
                .map(({ lines }) => lines), false)[0]
            if (sketchHit) return { hit: sketchHit, target: { nodeId: String(sketchHit.object.userData.nodeId) } }

            return { hit: bodyHit, target: bodyHit && renderedMeshRef.current
                ? meshTarget(renderedMeshRef.current, bodyHit.faceIndex ?? undefined) : null }
        }

        const updatePointer = (event: PointerEvent) => {
            const result = pick(event)
            const point = result ? result.hit?.point ?? raycaster.ray.intersectPlane(xyPlane, planePoint) : null

            setCursorPosition(point
                ? { x: point.x, y: point.y, z: point.z }
                : null)
            const target = event.buttons === 0 ? result?.target ?? null : null
            handlersRef.current.onHover(target)
            renderer.domElement.style.cursor = target ? 'pointer' : ''
        }

        const clearHover = () => {
            pendingPointer = null
            lastPointer = null
            setCursorPosition(null)
            handlersRef.current.onHover(null)
            renderer.domElement.style.cursor = ''
        }
        const handlePointerMove = (event: PointerEvent) => {
            gesture.move(event)
            // Raycast at most once per frame, including on high-frequency mice.
            pendingPointer = event
            lastPointer = event
        }
        const handlePointerDown = (event: PointerEvent) => {
            container.focus({ preventScroll: true })
            gesture.down(event)
            clearHover()
        }
        const handlePointerUp = (event: PointerEvent) => {
            if (gesture.up(event)) handlersRef.current.onSelect(pick(event)?.target ?? null)
            lastPointer = event
            pendingPointer = event
        }
        const handleCancel = () => { gesture.cancel(); clearHover() }
        const handleCameraChange = () => {
            if (lastPointer?.buttons === 0) pendingPointer = lastPointer
        }

        renderer.domElement.addEventListener('pointermove', handlePointerMove)
        renderer.domElement.addEventListener('pointerleave', clearHover)
        renderer.domElement.addEventListener('pointerdown', handlePointerDown)
        renderer.domElement.addEventListener('pointerup', handlePointerUp)
        renderer.domElement.addEventListener('pointercancel', handleCancel)
        window.addEventListener('blur', handleCancel)
        controls.addEventListener('change', handleCameraChange)

        let animationFrameId = 0

        let displayedGridStep = 0
        const animate = (time = performance.now()) => {
            controls.update()
            if (pendingPointer) {
                const event = pendingPointer
                pendingPointer = null
                updatePointer(event)
            }
            const step = grid.update(camera, controls.target, container.clientHeight, modelRadiusRef.current, time)
            if (step !== displayedGridStep) {
                displayedGridStep = step
                setGridStep(step)
            }

            renderer.render(scene, camera)

            animationFrameId = requestAnimationFrame(animate)
        }

        animate()

        const handleResize = () => {
            const newWidth = Math.max(container.clientWidth, 1)
            const newHeight = Math.max(container.clientHeight, 1)

            resizeCamera(camera, newWidth / newHeight)

            renderer.setSize(newWidth, newHeight)
        }

        const resizeObserver = new ResizeObserver(handleResize)
        resizeObserver.observe(container)

        return () => {
            resizeObserver.disconnect()
            renderer.domElement.removeEventListener('pointermove', handlePointerMove)
            renderer.domElement.removeEventListener('pointerleave', clearHover)
            renderer.domElement.removeEventListener('pointerdown', handlePointerDown)
            renderer.domElement.removeEventListener('pointerup', handlePointerUp)
            renderer.domElement.removeEventListener('pointercancel', handleCancel)
            window.removeEventListener('blur', handleCancel)
            controls.removeEventListener('change', handleCameraChange)

            cancelAnimationFrame(animationFrameId)

            controls.dispose()

            grid.dispose()
            gridRef.current = null

            renderer.dispose()

            sceneRef.current = null
            cameraRef.current = null
            changeProjectionRef.current = null
            controlsRef.current = null

            renderer.domElement.remove()
        }
    }, [theme])

    useEffect(() => {
        gridRef.current?.setVisibility(showGrid, showAxes)
    }, [showGrid, showAxes, theme])

    useEffect(() => {
        const scene = sceneRef.current

        if (!scene || !mesh) {
            return
        }

        if (modelRef.current) {
            scene.remove(modelRef.current)

            modelRef.current.geometry.dispose()

            const material = modelRef.current.material

            if (Array.isArray(material)) {
                material.forEach((item) => item.dispose())
            } else {
                material.dispose()
            }
        }

        const geometry = new THREE.BufferGeometry()

        geometry.setAttribute(
            'position',
            new THREE.Float32BufferAttribute(mesh.vertices, 3),
        )

        geometry.setAttribute(
            'normal',
            new THREE.Float32BufferAttribute(mesh.normals, 3),
        )

        geometry.setIndex(mesh.triangles)

        const material = new THREE.MeshStandardMaterial({
            color: theme === 'light' ? 0x98a3b2 : 0xb0b0b0,
            roughness: 0.7,
            metalness: 0.1,
        })

        const model = new THREE.Mesh(
            geometry,
            [material],
        )

        // Draw the existing triangle indices; no CAD rebuild or second tessellation.
        const triangulationMaterial = new THREE.MeshBasicMaterial({
            color: theme === 'light' ? 0x4f356b : 0x3c2554,
            wireframe: true,
            transparent: true,
            opacity: 0.65,
            depthWrite: false,
        })
        const triangulation = new THREE.Mesh(geometry, [triangulationMaterial])
        triangulation.visible = false
        triangulation.renderOrder = 3
        model.add(triangulation)
        triangulationRef.current = { overlay: triangulation, surface: material }
        // Push only the filled surface back to keep coplanar triangle edges clear.
        material.polygonOffsetFactor = 1
        material.polygonOffsetUnits = 1

        modelRef.current = model
        renderedMeshRef.current = mesh

        scene.add(model)

        geometry.computeBoundingSphere()
        geometry.computeBoundingBox()
        const highlights = {
            selected: createModelHighlight(geometry, theme === 'light' ? 0x9c6fd5 : 0xb58bea, 0.48),
            hovered: createModelHighlight(geometry, theme === 'light' ? 0xc5a2ed : 0xd7bbff, 0.38),
        }
        highlights.hovered.mesh.renderOrder = 2
        highlightsRef.current = highlights
        scene.add(highlights.selected.mesh, highlights.hovered.mesh)
        return () => {
            scene.remove(model)
            scene.remove(highlights.selected.mesh, highlights.hovered.mesh)
            highlights.selected.dispose()
            highlights.hovered.dispose()
            geometry.dispose()
            material.dispose()
            triangulationMaterial.dispose()

            if (modelRef.current === model) {
                modelRef.current = null
                triangulationRef.current = null
                renderedMeshRef.current = null
                highlightsRef.current = null
            }
        }
    }, [mesh, theme])

    useEffect(() => {
        const scene = sceneRef.current
        if (!scene) return
        const displays = sketches.map((sketch) => createSketchDisplay(sketch, theme))
        sketchDisplaysRef.current = displays
        for (const display of displays) scene.add(display.lines)
        return () => {
            for (const display of displays) { scene.remove(display.lines); display.dispose() }
            sketchDisplaysRef.current = []
        }
    }, [sketches, theme])

    useEffect(() => {
        const model = modelRef.current
        if (model && mesh) applyBodyVisibility(model, mesh, visibleNodes)
        const sphere = sceneBoundingSphere(mesh, sketches, visibleNodes)
        if (sphere) modelRadiusRef.current = sphere.radius
    }, [mesh, sketches, visibleNodes, theme])

    // Fit only when geometry changes. An eye toggle never resets pan, orbit or zoom.
    useEffect(() => {
        const camera = cameraRef.current
        const controls = controlsRef.current
        const sphere = sceneBoundingSphere(mesh, sketches, visibleNodesRef.current)
            ?? sceneBoundingSphere(mesh, sketches, new Set(sketches.map(({ name }) => `sketch:${name}`)))
        if (camera && controls && sphere && sphere.radius > 0) {
            modelRadiusRef.current = sphere.radius
            const distance = fitCameraToSphere(camera, controls.target, sphere)
            controls.maxDistance = Math.max(1500, distance * 5)
            controls.update()
        }
    }, [mesh, sketches, theme])

    useEffect(() => {
        changeProjectionRef.current?.(projection)
    }, [projection, theme])

    useEffect(() => {
        const triangulation = triangulationRef.current
        if (!triangulation) return
        triangulation.overlay.visible = showTriangulation
        triangulation.surface.polygonOffset = showTriangulation
    }, [mesh, theme, showTriangulation])

    useEffect(() => {
        const highlights = highlightsRef.current
        if (!mesh || !highlights) return
        highlights.selected.setRanges(visibleSelectionRanges(mesh, selection, bodies, visibleNodes), selection?.faceIndex !== undefined ? 0.7 : 0.48)
        highlights.hovered.setRanges(sameTarget(selection, hovered) ? [] : visibleSelectionRanges(mesh, hovered, bodies, visibleNodes))
        for (const display of sketchDisplaysRef.current) {
            const id = String(display.lines.userData.nodeId)
            display.update(visibleNodes.has(id), selection?.nodeId === id || selection?.nodeId === 'sketches' || selection?.nodeId === 'document', hovered?.nodeId === id)
        }
    }, [mesh, sketches, theme, bodies, selection, hovered, visibleNodes])

    const targetLabel = (target: ModelTarget) => {
        const name = target.nodeId.includes(':') ? target.nodeId.slice(target.nodeId.indexOf(':') + 1) : t('Model')
        if (target.faceIndex !== undefined) return t('{name} · грань {index}', { name, index: number(target.faceIndex + 1) })
        if (target.nodeId.startsWith('sketch:')) return t('Эскиз: {name}', { name })
        if (target.nodeId.startsWith('feature:')) return t('Операция: {name}', { name })
        return name
    }
    const selectedSketch = selection?.nodeId.startsWith('sketch:')
    const hasVisibleSelection = selectedSketch ? visibleNodes.has(selection?.nodeId ?? '')
        : mesh && visibleSelectionRanges(mesh, selection, bodies, visibleNodes).length > 0
    const relatedSelection = selection?.nodeId.startsWith('feature:') && !visibleNodes.has(`body:${selection.nodeId.slice(8)}`)

    return (
        <div className="viewport">
            <div ref={containerRef} className="viewport__canvas" tabIndex={0} role="region"
                aria-label={t('3D-модель')}
                title={t('Клик — выбрать грань · пустое место или Esc — снять выбор · перетаскивание — вращать')}
                onKeyDown={(event) => {
                    if (event.key === 'Escape') { event.preventDefault(); onSelect(null); onHover(null) }
                }} />
            <div className="viewport__display-controls">
                <button type="button" className="viewport__triangulation-toggle"
                    aria-label={t('Сетка модели')}
                    aria-pressed={showTriangulation}
                    disabled={!mesh || mesh.triangles.length === 0}
                    title={t(showTriangulation ? 'Скрыть сетку модели' : 'Показать сетку модели')}
                    onClick={onToggleTriangulation}>
                    <WireframeIcon />
                </button>
            </div>
            {hovered?.faceIndex !== undefined && !sameTarget(selection, hovered) && (
                <div className="viewport__hover-label">{targetLabel(hovered)}</div>
            )}
            {selection && (
                <div className="viewport__selection" role="status" aria-label={t('Выбранная геометрия')}>
                    <span className="viewport__selection-text">
                        <strong>{t('Выбрано: {name}', { name: targetLabel(selection) })}</strong>
                        {selectedSketch && hasVisibleSelection && <span>{t('Контур эскиза')}</span>}
                        {(!hasVisibleSelection || relatedSelection) && (
                            <span>{t(hasVisibleSelection ? 'Подсвечены связанные результаты' : 'Объект скрыт')}</span>
                        )}
                    </span>
                    <button type="button" aria-label={t('Снять выделение')} title={t('Снять выделение (Esc)')}
                        onClick={() => { onSelect(null); onHover(null) }}>×</button>
                </div>
            )}
            {showGrid && gridStep !== null && (
                <div className="viewport__grid-scale" aria-label={t('Шаг сетки')}
                    title={t('Мелкая ячейка: {minor} мм; крупная: {major} мм', { minor: formatGridSpacing(gridStep, locale), major: formatGridSpacing(gridStep * 5, locale) })}>
                    {t('Сетка')} <strong>{formatGridSpacing(gridStep, locale)} {t('мм')}</strong>
                </div>
            )}

            <div className="viewport__statusbar">
                <div className="viewport__model-info">
                    <span className="viewport__model-icon" aria-hidden="true">▣</span>
                    <span>
                        {number(bodyCount)} {countNoun(bodyCount, 'body', locale)}
                    </span>
                </div>

                <div className="viewport__message" role="status" aria-live="polite">
                    <span className={`viewport__level viewport__level--${status.level.toLowerCase()}`}>
                        {t(status.level)}
                    </span>
                    <span className="viewport__message-text" title={statusText}>
                        {statusText}
                    </span>
                </div>

                <div className="viewport__coordinates" aria-label={t('Координаты курсора')}>
                    <span className="viewport__coord-x">
                        X {cursorPosition ? number(cursorPosition.x, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'}
                    </span>
                    <span className="viewport__coord-y">
                        Y {cursorPosition ? number(cursorPosition.y, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'}
                    </span>
                    <span className="viewport__coord-z">
                        Z {cursorPosition ? number(cursorPosition.z, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—'}
                    </span>
                    <span className="viewport__units">{t('мм')}</span>
                </div>
            </div>
        </div>
    )
}

export default Viewport
