import type { ExpectedTarget } from './composables/useSelectionRebind'
import type { SlideSourceBaseline, useStudioHistory } from './composables/useSlideSource'
import type { selectionCapability } from './selection-capability'
import type { ActionLabel } from './i18n'
import type { InjectionKey } from 'vue'
import type { SourceRange } from './types'
import type { useSlideCanvas } from './composables/useSlideCanvas'
import type { useTransformGizmo } from './composables/useTransformGizmo'
import type { useShapeTools } from './composables/useShapeTools'
import type { useTextEditor } from './composables/useTextEditor'
import { inject, shallowRef } from 'vue'

/**
 * Everything a panel needs, assembled once in `StudioRoot` and provided down.
 * Panels stay presentational: they read the current slide and call `commit`,
 * they never talk to the dev server themselves.
 */
export interface StudioContext {
  capability: () => ReturnType<typeof selectionCapability>
  no: () => number
  baseline: () => SlideSourceBaseline
  content: () => string
  sourceReady: () => boolean
  frontmatter: () => Record<string, any>
  note: () => string
  canvas: ReturnType<typeof useSlideCanvas>
  gizmo: ReturnType<typeof useTransformGizmo>
  text: ReturnType<typeof useTextEditor>
  history: Pick<ReturnType<typeof useStudioHistory>, 'undo' | 'redo'>
  shapes: ReturnType<typeof useShapeTools>
  /** A gesture may keep its selection while Slidev refreshes the rendered page. */
  commit: (content: string, label: ActionLabel, options?: { keepSelection?: boolean, expectedTarget?: ExpectedTarget, baseline?: SlideSourceBaseline, onSaved?: (base: SlideSourceBaseline) => void }) => Promise<void>
  setFrontmatter: (values: Record<string, any>, label: ActionLabel, baseline?: SlideSourceBaseline) => Promise<void>
  setNote: (note: string, baseline?: SlideSourceBaseline) => Promise<void>
  /** Apply the active edit and wait for current writes before saving/exporting. */
  save: () => Promise<boolean>
  /** Range of the current selection, or `null` when nothing is selected. */
  range: () => SourceRange | null
  /** Selects a block that was just inserted, so it can be configured at once. */
  selectInserted: (tag?: string, range?: SourceRange) => Promise<boolean>
  selectInsertedMany?: (items: { range: SourceRange, tag?: string }[]) => Promise<boolean>
  /**
   * Selects whatever is under a point, looking through the editor's own chrome.
   * A press on the selection overlay that turns out to be a click rather than a
   * drag uses this, so clicking again reaches what lies underneath.
   */
  selectThrough: (x: number, y: number) => void
  /** Reuse a canvas press after the inline editor has read and submitted its draft. */
  selectOnPointer: (event: PointerEvent, startDrag?: boolean) => void
  go: (no: number) => void
}

export const studioKey = Symbol('slidev-studio') as InjectionKey<StudioContext>

/**
 * The same context, reachable from outside the component tree.
 *
 * Slidev's setup files, the context menu among them, run before and outside any
 * component, so `inject` is not available to them. `StudioRoot` fills this in
 * while it is mounted and empties it when it is not, which is also how a caller
 * can tell whether there is an editor to talk to at all.
 */
export const studioContext = shallowRef<StudioContext | null>(null)

export function useStudio(): StudioContext {
  const context = inject(studioKey)
  if (!context)
    throw new Error('[slidev-studio] Studio panels must be rendered inside StudioRoot')
  return context
}
