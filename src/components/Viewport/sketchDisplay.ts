import * as THREE from 'three'
import type { SketchLines } from '../../cad/meshCadSketches.ts'

export function createSketchDisplay(sketch: SketchLines, theme: 'dark' | 'light') {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(sketch.positions, 3))
    const material = new THREE.LineBasicMaterial({
        transparent: true, opacity: 0.8, depthWrite: false, depthTest: false,
    })
    const lines = new THREE.LineSegments(geometry, material)
    lines.userData.nodeId = `sketch:${sketch.name}`
    lines.renderOrder = 4
    return {
        lines,
        update(visible: boolean, selected: boolean, hovered: boolean) {
            lines.visible = visible
            material.color.set(selected ? 0xf0ad4e : hovered ? 0xd5a7f5 : theme === 'light' ? 0x9762bd : 0xbe91e2)
            material.opacity = selected || hovered ? 1 : 0.8
        },
        dispose() { geometry.dispose(); material.dispose() },
    }
}
