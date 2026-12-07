import type { ActionLabel } from '../i18n'
import type { SlideInfo, SlidePatch } from '@slidev/types'
import type { MaybeRefOrGetter } from 'vue'
import type { WriteBaseline } from '../../shared/write-baseline'
import { useDynamicSlideInfo } from '@slidev/client/composables/useSlideInfo.ts'
import { computed, ref, toValue } from 'vue'
import { patchFrontmatterRaw } from '../md/frontmatter'
import { busy, invalidateSelection, reportError, selection } from '../state'
import { action, t } from '../i18n'
import { serverErrorText } from '../i18n/errors'
import { trackProjectWrite } from '../project-save'

/** A draft remembers both its page and the exact source it was derived from. */
export interface SlideSourceBaseline {
  no: number
  base: WriteBaseline
}

interface HistoryEntry {
  label: ActionLabel
  no: number
  before: WriteBaseline
  after: WriteBaseline
  undo: SlidePatch
  redo: SlidePatch
}

const undoStack = ref<HistoryEntry[]>([])
const redoStack = ref<HistoryEntry[]>([])
const HISTORY_LIMIT = 100
let writing = false

export const canUndo = computed(() => undoStack.value.length > 0)
export const canRedo = computed(() => redoStack.value.length > 0)
export const lastAction = computed(() => undoStack.value.at(-1)?.label ?? null)

function readBase(info: SlideInfo | null): WriteBaseline | null {
  const source = info?.source
  if (!source || typeof source.raw !== 'string')
    return null
  return { filepath: source.filepath, index: source.index, raw: source.raw }
}

function sameBase(a: WriteBaseline | null, b: WriteBaseline | null) {
  return !!a && !!b && a.filepath === b.filepath && a.index === b.index && a.raw === b.raw
}

function push(entry: HistoryEntry) {
  undoStack.value.push(entry)
  if (undoStack.value.length > HISTORY_LIMIT)
    undoStack.value.shift()
  redoStack.value = []
}

/** All slide writes capture a fixed page and source before the first await. */
async function write(
  no: number,
  expected: SlideSourceBaseline | null | undefined,
  prepare: (info: SlideInfo, base: WriteBaseline) => { patch: SlidePatch, saved?: (result: SlideInfo, after: WriteBaseline) => void } | undefined,
) {
  if (busy.value || writing) {
    const error = new Error(t('sourceBusy'))
    reportError(error)
    throw error
  }
  writing = true
  busy.value = true
  try {
    const { info } = useDynamicSlideInfo(no)
    const current = info.value
    const base = readBase(current)
    if (!current || !base || (expected !== undefined && (!expected || expected.no !== no || !sameBase(expected.base, base))))
      return await trackProjectWrite(async () => { throw new Error(t('sourceChanged')) })

    const edit = prepare(current, base)
    if (!edit) return { no, base }

    return await trackProjectWrite(async () => {
      const response = await fetch(`${import.meta.env.BASE_URL}@studio/slide`, {
        method: 'POST',
        headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ no, base, patch: edit.patch }),
      })
      const result = await response.json()
      if (result?.error) throw new Error(serverErrorText(result), { cause: result.code })
      if (!response.ok) throw new Error(t('errorRequest', { status: response.status }))
      const after = readBase(result)
      if (!after) throw new Error(t('sourceChanged'))

      // Slidev's HMR may have already installed this write, or even a newer
      // external edit. Never replace a cache entry that moved beyond our base.
      const cached = readBase(info.value)
      if (sameBase(cached, base)) info.value = result
      else if (!sameBase(cached, after)) throw new Error(t('sourceChangedDuringSave'))
      edit.saved?.(result, after)
      return { no, base: after }
    })
  }
  catch (error) {
    // Disk may have moved on before HMR reaches this window.
    if (error instanceof Error && error.cause === 'sourceConflict' && selection.value?.no === no)
      invalidateSelection(error)
    else reportError(error)
    throw error
  }
  finally {
    writing = false
    busy.value = false
  }
}

export function useSlideSource(no: MaybeRefOrGetter<number>) {
  const slideNo = computed(() => toValue(no))
  const { info } = useDynamicSlideInfo(slideNo)

  // Work on authored Markdown, not the output of a deck's transformSlide hook.
  const content = computed(() => info.value?.source.contentRaw ?? '')
  const frontmatter = computed(() => info.value?.frontmatter ?? {})
  const note = computed(() => info.value?.note ?? '')

  function baseline(): SlideSourceBaseline | null {
    const base = readBase(info.value)
    return base ? { no: slideNo.value, base } : null
  }

  function setContent(next: string, label: ActionLabel, options: { history?: boolean, baseline?: SlideSourceBaseline | null } = {}) {
    const page = slideNo.value
    return write(page, options.baseline, (current, before) => {
      if (current.source.contentRaw === next) return
      return {
        patch: { content: next },
        saved: (result, after) => {
          if (options.history !== false && !sameBase(before, after))
            push({ label, no: page, before, after, undo: { content: current.source.contentRaw }, redo: { content: result.source.contentRaw } })
        },
      }
    })
  }

  /** Keep ordinary YAML line edits and structured edits in one disk write. */
  async function setFrontmatter(values: Record<string, any>, label: ActionLabel, expected?: SlideSourceBaseline | null) {
    const page = slideNo.value
    await write(page, expected, (current, before) => {
      const original = current.source.frontmatterRaw ?? ''
      const { raw, unhandled } = patchFrontmatterRaw(original, values)
      const patch: SlidePatch = {}
      if (Object.keys(values).some(key => !unhandled.includes(key))) patch.frontmatterRaw = raw
      if (unhandled.length) patch.frontmatter = Object.fromEntries(unhandled.map(key => [key, values[key]]))
      if (!Object.keys(patch).length) return
      return {
        patch,
        saved: (result, after) => {
          if (!sameBase(before, after))
            push({ label, no: page, before, after, undo: { frontmatterRaw: original }, redo: { frontmatterRaw: result.source.frontmatterRaw ?? '' } })
        },
      }
    })
  }

  async function setNote(next: string, expected?: SlideSourceBaseline | null) {
    const page = slideNo.value
    await write(page, expected, (current, before) => {
      if ((current.note ?? '') === next) return
      return {
        patch: { note: next },
        saved: (result, after) => {
          if (!sameBase(before, after))
            push({ label: action('presenterNotes'), no: page, before, after, undo: { note: current.source.note ?? '' }, redo: { note: result.source.note ?? '' } })
        },
      }
    })
  }

  return { info, content, frontmatter, note, baseline, setContent, setFrontmatter, setNote }
}

/** Replay only an exact known snapshot; failed requests leave both stacks intact. */
export function useStudioHistory(replayContent?: (no: number, content: string, label: ActionLabel, save: () => Promise<unknown>) => Promise<unknown>) {
  function replay(direction: 'undo' | 'redo') {
    const from = direction === 'undo' ? undoStack : redoStack
    const to = direction === 'undo' ? redoStack : undoStack
    const entry = from.value.at(-1)
    if (!entry) return
    const expected = direction === 'undo' ? entry.after : entry.before
    const target = direction === 'undo' ? entry.before : entry.after
    const save = () => write(entry.no, { no: entry.no, base: expected }, () => ({
      patch: entry[direction],
      saved: (_result, actual) => {
        from.value.pop()
        // Canonical serialization may change whitespace. Use the actual
        // persisted baseline for the reverse action and its adjacent snapshot,
        // but do not bridge an external edit between two history entries.
        const adjacent = from.value.findLast(item => item.no === entry.no)
        const nextExpected = direction === 'undo' ? 'after' : 'before'
        if (adjacent && sameBase(adjacent[nextExpected], target))
          adjacent[nextExpected] = actual
        if (direction === 'undo') entry.before = actual
        else entry.after = actual
        to.value.push(entry)
      },
    }))
    const content = entry[direction].content
    return replayContent && content !== undefined ? replayContent(entry.no, content, entry.label, save) : save()
  }

  async function undo() { await replay('undo') }
  async function redo() { await replay('redo') }

  function reset() {
    undoStack.value = []
    redoStack.value = []
  }

  return { undo, redo, reset, canUndo, canRedo, lastAction }
}
