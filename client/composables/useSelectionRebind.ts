import type { SourceRange, StudioTarget } from '../types'
import { nextTick, onScopeDispose, watch, watchEffect } from 'vue'
import { mappedElements } from '../dom'
import { describeTarget as describe, sameRange, selectionIsCurrent, acceptRenderedTarget, observeRenderedElements } from '../selection-target'
import { selection, selectedTargets, setSelectedTargets, studioOpen, invalidateSelection } from '../state'
import { t } from '../i18n'
import { getBlock, toLines } from '../md/lines'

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
    return pending = { targets, no: no(), before: content(), intended }
  }

  function cancelWrite(token: WriteToken) {
    if (pending !== token) return
    pending = null
    if (token.before !== content() && selection.value === token.targets.at(-1)) invalidateSelection()
  }

  function stillSelected(token: WriteToken) {
    return no() === token.no && studioOpen.value && selection.value === token.targets.at(-1)
      && selectedTargets.value.length === token.targets.length
      && selectedTargets.value.every((target, index) => target === token.targets[index])
  }

  async function finishWrite(token: WriteToken, keepSelection = false) {
    if (pending !== token) return
    try {
      if (!token.targets.length || !stillSelected(token)) return
      const after = content()
      if (token.intended !== undefined && token.intended.trim() !== after.trim()) {
        invalidateSelection()
        return
      }
      const regions = token.targets.map(target => target.range ? writtenRange(token.before, after, target.range) : null)
      // Geometry updates can affect multiple disjoint objects. They retain
      // their precise ranges and signatures when the line count is unchanged.
      if (keepSelection && toLines(token.before).length === toLines(after).length) {
        const next = token.targets.map(target => describe(target.el, token.no, after, true))
        if (next.every((target, index) => target.prop || sameRange(target.range, token.targets[index].range))) {
          for (let index = 0; index < regions.length; index++) regions[index] = token.targets[index].range
          if (next.every(target => document.contains(target.el))) {
            // The server response can arrive before the new DOM. Unchanged
            // ranges are still valid after our own completed in-place write.
            for (const el of mappedElements(token.no)) {
              const old = describe(el, token.no, token.before, true)
              const updated = describe(el, token.no, after, true)
              if (old.range && updated.range && sameRange(old.range, updated.range)
                && getBlock(token.before, old.range) === getBlock(after, updated.range))
                acceptRenderedTarget(updated)
            }
            next.forEach(acceptRenderedTarget)
            setSelectedTargets(next)
            return
          }
        }
      }
      if (token.targets.some((target, index) => !target.prop && !regions[index])) {
        invalidateSelection()
        return
      }
      const deadline = Date.now() + 1500
      await nextTick()
      while (Date.now() < deadline && stillSelected(token) && content() === after) {
        const live = mappedElements(token.no).filter(el => document.contains(el)).map(el => describe(el, token.no, after, true))
        const targets = token.targets.map((previous, index) => {
          const region = regions[index]
          const matches = live.filter(target => previous.prop
            ? target.prop === previous.prop
            : target.kind === previous.kind && target.tag === previous.tag && target.range && region
              && target.range[0] >= region[0] && target.range[1] <= region[1])
          // Never choose the nearest same-kind object or a first duplicate.
          return matches.length === 1 ? matches[0] : null
        })
        if (targets.every((target): target is StudioTarget => !!target) && new Set(targets.map(target => target.el)).size === targets.length) {
          targets.forEach(acceptRenderedTarget)
          setSelectedTargets(targets)
          return
        }
        await new Promise(resolve => setTimeout(resolve, 40))
      }
      if (stillSelected(token)) invalidateSelection()
    }
    finally {
      if (pending === token) pending = null
    }
  }

  watch(selection, target => {
    if (!pending && target && selectionIsCurrent(target, no(), content()))
      observeRenderedElements(mappedElements(no()), content())
  }, { flush: 'sync' })

  // An external source edit cannot establish which of several otherwise
  // identical objects survived. Drop the selection before subsequent actions
  // can use its former line numbers (including when its DOM node survives).
  watch(content, (next, before) => {
    if (next !== before && !pending && selection.value && selection.value.sourceSnapshot !== next)
      invalidateSelection()
  }, { flush: 'sync' })

  let observer: MutationObserver | null = null
  watchEffect(() => {
    observer?.disconnect()
    observer = null
    if (!studioOpen.value) return

    observer = new MutationObserver(() => {
      if (pending || !selection.value || selectedTargets.value.every(target => document.contains(target.el))) return
      const targets = selectedTargets.value
      if (targets.some(target => !selectionIsCurrent(target, no(), content()))) { invalidateSelection(); return }
      // Component-only HMR did not change Markdown. Exact ranges are still
      // valid, but require one live candidate for every selected object.
      const live = mappedElements(no()).map(el => describe(el, no(), content()))
      const rebound = targets.map(previous => {
        const matches = live.filter(target => previous.prop ? target.prop === previous.prop
          : target.kind === previous.kind && target.tag === previous.tag && sameRange(target.range, previous.range))
        return matches.length === 1 ? matches[0] : null
      })
      if (rebound.every((target): target is StudioTarget => !!target)) setSelectedTargets(rebound)
      else invalidateSelection()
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

  return { beginWrite, finishWrite, cancelWrite, selectInserted, selectInsertedMany }
}
