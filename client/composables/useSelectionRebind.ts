import type { SourceRange, StudioTarget, TargetKind } from '../types'
import { nextTick, onScopeDispose, watch, watchEffect } from 'vue'
import { mappedElements } from '../dom'
import { describeTarget as describe, sameRange, selectionIsCurrent, acceptRenderedTarget, observeRenderedElements, annotationStamp } from '../selection-target'
import { selection, selectedTargets, setSelectedTargets, studioOpen, invalidateSelection, busy, clearSelection } from '../state'
import { t, type ActionLabel } from '../i18n'
import { toLines } from '../md/lines'
import { positionedUnit, readDrag, writeDrag } from '../md/drag'
import { writePositions } from '../md/batch'

/** Locate the affected lines of a write we initiated, not an external change. */
export function writtenRange(before: string, after: string, range: SourceRange): SourceRange | null {
  const old = toLines(before), next = toLines(after)
  let start = 0
  while (start < old.length && start < next.length && old[start] === next[start]) start++
  let end = old.length, newEnd = next.length
  while (end > start && newEnd > start && old[end - 1] === next[newEnd - 1]) { end--; newEnd-- }
  if (end <= range[0]) return [range[0] + newEnd - end, range[1] + newEnd - end]
  if (start >= range[1]) return range
  // This write changed only the selected block. Its new extent may differ
  // (for example wrapping a paragraph in v-drag or editing multiline text).
  if (start >= range[0] && end <= range[1] && newEnd > start)
    return [range[0], range[1] + newEnd - end]
  return null
}

interface WriteToken {
  targets: StudioTarget[]
  no: number
  before: string
  intended?: string
  rendered: Map<HTMLElement, string>
  conflicted?: boolean
}

export interface ExpectedTarget {
  range: SourceRange
  kind: TargetKind
  tag?: string
}

interface RebindOptions {
  keepSelection?: boolean
  expectedTarget?: ExpectedTarget
  /** History may intentionally remove an object. */
  history?: 'position' | 'clear'
}

/** The inverse of a known wrapper insertion uses the whole wrapper's range. */
function targetRegion(before: string, after: string, range: SourceRange): SourceRange | null {
  const unit = positionedUnit(before, range)
  const drag = readDrag(before, range)
  if (drag?.via === 'wrapper' && drag.pos && !sameRange(unit, range)) {
    const unwrapped = writtenRange(before, after, unit)
    if (unwrapped && !readDrag(after, unwrapped) && writeDrag(after, unwrapped, drag.pos).trim() === before.trim())
      return unwrapped
  }
  return writtenRange(before, after, range)
}

/** Keep selections bound only while the source identity remains established. */
export function useSelectionRebind(no: () => number, content: () => string) {
  let pending: WriteToken | null = null

  function beginWrite(intended?: string): WriteToken {
    if (pending) throw new Error(t('sourceBusy'))
    const targets = selectedTargets.value
    if (targets.some(target => !selectionIsCurrent(target, no(), content()))) {
      invalidateSelection()
      throw new Error(t('selectionChanged'))
    }
    const elements = mappedElements(no())
    observeRenderedElements(elements, content())
    return pending = { targets, no: no(), before: content(), intended,
      rendered: new Map(elements.map(el => [el, annotationStamp(el)])) }
  }

  function cancelWrite(token: WriteToken) {
    if (pending !== token) return
    pending = null
    if ((token.conflicted || token.before !== content()) && selection.value === token.targets.at(-1)) invalidateSelection()
  }

  function stillSelected(token: WriteToken) {
    return no() === token.no && studioOpen.value && selection.value === token.targets.at(-1)
      && selectedTargets.value.length === token.targets.length
      && selectedTargets.value.every((target, index) => target === token.targets[index])
  }

  async function finishWrite(token: WriteToken, options: RebindOptions = {}) {
    if (pending !== token) return
    const wasBusy = busy.value
    const lost = () => options.history ? clearSelection() : invalidateSelection()
    try {
      if (!token.targets.length || !stillSelected(token)) return
      const after = content()
      if (token.conflicted || token.intended !== undefined && token.intended.trim() !== after.trim()) {
        invalidateSelection()
        return
      }
      if (after === token.before && token.targets.every(target => document.contains(target.el))) return
      if (options.history === 'clear') { clearSelection(); return }

      const regions = token.targets.map(target => target.range ? targetRegion(token.before, after, target.range) : null)
      // Disjoint geometry edits preserve exact ranges only when replacing the
      // positions accounts for the entire write, not merely its line count.
      if ((options.keepSelection || options.history) && toLines(token.before).length === toLines(after).length) {
        const changes = token.targets.flatMap(target => {
          const pos = target.range && readDrag(after, target.range)?.pos
          return pos && target.range ? [{ range: target.range, pos }] : []
        })
        if (changes.length === token.targets.length && writePositions(token.before, changes).trim() === after.trim())
          token.targets.forEach((target, index) => { regions[index] = target.range })
      }
      const expected = token.targets.length === 1 ? options.expectedTarget : undefined
      if (expected) regions[0] = expected.range
      if (token.targets.some((target, index) => !target.prop && !regions[index])) {
        lost()
        return
      }

      busy.value = true
      const deadline = Date.now() + 1500
      await nextTick()
      while (Date.now() < deadline && stillSelected(token) && !token.conflicted && content() === after) {
        // A source range alone does not prove the DOM was updated. In
        // particular a stale sibling can still have the new block's line hint.
        const live = mappedElements(token.no).filter(el => document.contains(el)
          && (!token.rendered.has(el) || token.rendered.get(el) !== annotationStamp(el)))
          .map(el => describe(el, token.no, after, true))
        const targets = token.targets.map((previous, index) => {
          const region = regions[index]
          const matches = live.filter(target => {
            if (previous.prop) return target.prop === previous.prop
            if (!target.range || !region || target.kind !== (expected?.kind ?? previous.kind)
              || target.tag !== (expected ? expected.tag : previous.tag)) return false
            if (expected ? !sameRange(target.range, region) : target.range[0] < region[0] || target.range[1] > region[1]) return false
            const drag = readDrag(after, target.range)
            // A wrapper promotion is not complete until the wrapper exists in
            // the rendered tree, even if an old heading's text still matches.
            const wrapper = target.el.closest('[data-drag-id]')
            if (drag?.via === 'wrapper' && !wrapper) return false
            if (!drag && previous.range && readDrag(token.before, previous.range)?.via === 'wrapper' && wrapper) return false
            return true
          })
          return matches.length === 1 ? matches[0] : null
        })
        if (targets.every((target): target is StudioTarget => !!target) && new Set(targets.map(target => target.el)).size === targets.length) {
          // Fresh siblings belong to this render too. Remember their revision
          // so a later external edit cannot turn an unseen duplicate into a hit.
          live.forEach(acceptRenderedTarget)
          setSelectedTargets(targets)
          return
        }
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      if (stillSelected(token)) {
        if (token.conflicted || content() !== after) invalidateSelection()
        else lost()
      }
    }
    finally {
      busy.value = wasBusy
      if (pending === token) pending = null
    }
  }

  /** History uses the same transaction as ordinary content edits. */
  async function replayContent(page: number, next: string, label: ActionLabel, replay: () => Promise<unknown>) {
    if (page !== no()) return replay()
    if (selectedTargets.value.some(target => !selectionIsCurrent(target, page, content()))) clearSelection()
    const token = beginWrite(next)
    try { await replay() }
    catch (error) { cancelWrite(token); throw error }
    const position = ['actionFreePosition', 'actionMove', 'actionResize', 'actionSetPosition', 'actionNudge', 'actionArrangeObjects'].includes(label.key)
    await finishWrite(token, { history: position ? 'position' : 'clear' })
  }

  watch(selection, target => {
    if (!pending && target && selectionIsCurrent(target, no(), content()))
      observeRenderedElements(mappedElements(no()), content())
  }, { flush: 'sync' })

  // An external source edit cannot establish which of several otherwise
  // identical objects survived. Drop the selection before subsequent actions
  // can use its former line numbers (including when its DOM node survives).
  watch(content, (next, before) => {
    if (next === before) return
    if (pending) {
      if (pending.intended !== undefined && pending.intended.trim() !== next.trim()) pending.conflicted = true
      return
    }
    if (selection.value && selection.value.sourceSnapshot !== next) invalidateSelection()
  }, { flush: 'sync' })

  let observer: MutationObserver | null = null
  watchEffect(() => {
    observer?.disconnect()
    observer = null
    if (!studioOpen.value) return

    let reconnecting = false
    observer = new MutationObserver(async () => {
      if (pending || reconnecting || !selection.value || selectedTargets.value.every(target => document.contains(target.el))) return
      const targets = selectedTargets.value
      const snapshot = content(), page = no()
      if (targets.some(target => !selectionIsCurrent(target, page, snapshot))) { invalidateSelection(); return }
      const unchanged = () => !pending && studioOpen.value && no() === page && content() === snapshot
        && selectedTargets.value.length === targets.length && selectedTargets.value.every((target, i) => target === targets[i])
      reconnecting = true
      try {
        const deadline = Date.now() + 1500
        while (unchanged() && Date.now() < deadline) {
          const live = mappedElements(page).map(el => describe(el, page, snapshot))
          const rebound = targets.map(previous => {
            const matches = live.filter(target => previous.prop ? target.prop === previous.prop
              : target.kind === previous.kind && target.tag === previous.tag && sameRange(target.range, previous.range))
            return matches.length === 1 ? matches[0] : null
          })
          if (rebound.every((target): target is StudioTarget => !!target)) {
            setSelectedTargets(rebound)
            return
          }
          await new Promise(resolve => setTimeout(resolve, 40))
        }
        if (unchanged()) invalidateSelection()
      }
      finally { reconnecting = false }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  onScopeDispose(() => { observer?.disconnect() })

  async function selectInserted(tag?: string, range?: SourceRange): Promise<boolean> {
    const expected = selection.value
    const slideNo = no(), snapshot = content()
    await nextTick()
    if (!range) return false
    const deadline = Date.now() + 1500
    while (Date.now() < deadline && no() === slideNo && content() === snapshot && selection.value === expected) {
      const candidates = mappedElements(slideNo).filter(el => !tag || el.dataset.studioTag === tag)
        .map(el => describe(el, slideNo, snapshot)).filter(target => sameRange(target.range, range))
      const roots = candidates.filter(target => !candidates.some(other => other.el !== target.el && other.el.contains(target.el)))
      if (roots.length === 1) {
        selection.value = roots[0]
        return true
      }
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    return false
  }

  async function selectInsertedMany(items: { range: SourceRange, tag?: string }[]) {
    if (!items.length) return false
    const expected = selection.value, expectedTargets = selectedTargets.value, slideNo = no(), snapshot = content()
    await nextTick()
    const deadline = Date.now() + 1500
    while (Date.now() < deadline && no() === slideNo && content() === snapshot && selection.value === expected && selectedTargets.value === expectedTargets && studioOpen.value) {
      const live = mappedElements(slideNo).map(el => describe(el, slideNo, snapshot))
      const targets = items.map(item => {
        const matches = live.filter(target => sameRange(target.range, item.range) && (!item.tag || item.tag === target.tag))
        return matches.length === 1 ? matches[0] : null
      })
      if (targets.every((target): target is StudioTarget => !!target) && new Set(targets.map(target => target.el)).size === targets.length) {
        setSelectedTargets(targets)
        return true
      }
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    return false
  }

  return { beginWrite, finishWrite, cancelWrite, replayContent, selectInserted, selectInsertedMany }
}
