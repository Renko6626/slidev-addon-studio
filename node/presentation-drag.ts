import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

// This private Slidev 52.19 / 53.0 entry is shared by v-drag, VDrag and VDragArrow.
// Keep the adapter deliberately narrow: an upstream change needs review.
const START_DRAGGING = /\bstartDragging\s*\(\s*\)\s*:\s*void\s*\{\s*if\s*\(\s*!enabled\s*\)\s*return\s*updateBounds\(\s*\)\s*activeDragElement\.value\s*=\s*state\s*\}/g

export function presentationDragPlugin(clientRoot: string): Plugin {
  const target = join(clientRoot, 'composables/useDragElements.ts').replace(/\\/g, '/')
  const diagnostic = (reason: string) =>
    `[slidev-studio] 不兼容原生拖拽适配: ${target}（${reason}）。保留 Slidev 原生拖拽，继续启动或构建。放映时请留意双击可能激活原生拖拽；建议使用已验证的 Slidev 52.19.0，或检查当前版本的 startDragging 实现后更新 Studio 适配。`
  return {
    name: 'slidev-studio-presentation-drag',
    enforce: 'pre',
    buildStart() {
      if (!existsSync(target))
        this.warn(diagnostic('找不到原生拖拽入口'))
    },
    transform(code, id) {
      if (id.split('?')[0].replace(/\\/g, '/') !== target)
        return null

      if ([...code.matchAll(/\bstartDragging\b/g)].length !== 1 || [...code.matchAll(START_DRAGGING)].length !== 1) {
        this.warn(diagnostic('预期唯一的 startDragging 方法不匹配'))
        return null
      }

      // Retain the original positioning, rendering, lifecycle and save logic.
      // Studio's own transform gizmo does not use this native entry.
      return { code: code.replace(START_DRAGGING, 'startDragging(): void {}'), map: null }
    },
  }
}
