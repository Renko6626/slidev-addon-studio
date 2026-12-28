import { t } from './i18n'
import type { ComponentFieldTarget } from './component-fields'
import type { TableCellPosition } from './md/table-cell'
import type { StudioTarget } from './types'
import type { TableRect } from '../shared/table'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref, shallowRef, watch } from 'vue'
import { editorOpenStorageKey } from '../shared/editor-mode'

export type PanelId = 'inspect' | 'animate' | 'layout' | 'transition' | 'layers' | 'source'
export type RibbonTab = 'file' | 'home' | 'insert' | 'design' | 'transition' | 'animate' | 'view' | 'object' | 'table'

/** Studio is off until asked for, so a normal `slidev` session is unchanged. */
export const studioOpen = useLocalStorage(editorOpenStorageKey, false)
export const activePanel = ref<PanelId>('inspect')
export const ribbonTab = ref<RibbonTab>('home')
export const library = ref<'components' | 'assets' | 'pagePresets' | null>(null)
export const slidesVisible = useLocalStorage('slidev-studio:slides-visible', true)
export const inspectorVisible = useLocalStorage('slidev-studio:inspector-visible', true)
export const notesVisible = useLocalStorage('slidev-studio:notes-visible', false)
export const dockWidth = useLocalStorage('slidev-studio:dock-width', 320)

/** Snap a dragged element to the canvas and to its neighbours. Hold Alt to skip. */
export const snapEnabled = useLocalStorage('slidev-studio:snap', true)
export const gridEnabled = useLocalStorage('slidev-studio:grid', false)
export const gridSize = useLocalStorage('slidev-studio:grid-size', 20)
/** Outline every mapped block, so it is obvious what can be selected. */
export const outlineEnabled = useLocalStorage('slidev-studio:outlines', false)

export const selection = shallowRef<StudioTarget | null>(null)
const multiple = shallowRef<StudioTarget[]>([])
/** A temporary canvas selection. Existing callers can keep selecting one primary object. */
export const selectedTargets = computed<StudioTarget[]>(() => {
  const primary = selection.value
  return primary ? multiple.value.includes(primary) ? multiple.value : [primary] : []
})
export function setSelectedTargets(targets: StudioTarget[]) {
  multiple.value = targets
  selection.value = targets.at(-1) ?? null
}
watch(selection, target => {
  if (!target || !multiple.value.includes(target)) multiple.value = []
}, { flush: 'sync' })
/** The table cell last clicked or edited, shared by the canvas, ribbon and sidebar. */
export const tableCell = shallowRef<TableCellPosition | null>(null)
/** The selected table rectangle, using -1 for its visible header. */
export const tableRange = shallowRef<TableRect | null>(null)
export const tableEditing = ref(false)
/** One-shot request from the table ribbon or sidebar to edit a cell. */
export const tableEditRequest = shallowRef<TableCellPosition | null>(null)
watch(selection, (target, previous) => {
  if (!target || target.tag !== 'StudioTable'
    || previous?.tag !== 'StudioTable' || previous.no !== target.no || previous.range?.[0] !== target.range?.[0]) {
    tableCell.value = null
    tableRange.value = null
  }
}, { flush: 'sync' })
watch(selectedTargets, (targets) => {
  if (targets.length > 1) {
    tableCell.value = null
    tableRange.value = null
  }
}, { flush: 'sync' })
export const marquee = shallowRef<{ left: number, top: number, width: number, height: number } | null>(null)
/**
 * The last click landed on the slide but on nothing the editor can trace.
 * Without this the click is simply dropped and the panel keeps saying "click
 * anything", which reads as the editor being broken rather than as that
 * particular thing not being editable.
 */
export const missed = shallowRef(false)
export const staleSelection = ref(false)
watch(selection, target => { if (target) staleSelection.value = false }, { flush: 'sync' })

export function invalidateSelection(reason: unknown = t('selectionChanged')) {
  clearSelection()
  staleSelection.value = true
  reportError(reason)
}

/** The selection's text is being edited in place. */
export const editing = ref(false)
/** One-shot request from the explicit source-edit command. */
export const editSourceRequested = ref(false)
export const insertFormulaRequested = ref(false)
export const editComponentField = shallowRef<ComponentFieldTarget | null>(null)
export const selectedComponentField = shallowRef<{ owner: HTMLElement, name: string } | null>(null)
watch(selection, () => { selectedComponentField.value = null }, { flush: 'sync' })
export const selectAllOnEdit = ref(false)
/** Consumed once on entry, so a mouse edit starts near the clicked text. */
export const editPointer = shallowRef<{ x: number, y: number } | null>(null)
export const hovered = shallowRef<StudioTarget | null>(null)

/** A write is in flight; the UI blocks further edits until it lands. */
export const busy = ref(false)
export const lastError = ref<string | null>(null)
export const lastCompileError = ref<string | null>(null)
if (import.meta.hot) {
  const onCompileError = ({ err }: { err: { message: string, id?: string, frame?: string, loc?: { file?: string, line?: number, column?: number } } }) => {
    const file = err.loc?.file ?? err.id
    lastCompileError.value = [file ? `${file}${err.loc?.line ? ':' + err.loc.line : ''}` : '', err.message, err.frame].filter(Boolean).join('\n')
  }
  import.meta.hot.on('vite:error', onCompileError)
  import.meta.hot.dispose(() => import.meta.hot?.off('vite:error', onCompileError))
}

export function reportError(error: unknown) {
  lastError.value = error instanceof Error ? error.message : String(error)
  // eslint-disable-next-line no-console
  console.error('[slidev-studio]', error)
  setTimeout(() => (lastError.value = null), 6000)
}

export function clearSelection() {
  staleSelection.value = false
  selection.value = null
  hovered.value = null
}

// A single place to look when something in the editor is not behaving: the
// live state is on `window.__studio__` while the dev server is running.
if (typeof window !== 'undefined')
  (window as any).__studio__ = { studioOpen, activePanel, selection, hovered, busy, lastError, editing, missed, tableCell, tableRange, tableEditing }
