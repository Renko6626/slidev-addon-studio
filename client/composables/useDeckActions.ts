import { useNav } from '@slidev/client'
import type { SlideInfo } from '@slidev/types'
import type { DeckRecoveryResult } from '../../shared/deck-recovery'
import type { WriteBaseline } from '../../shared/write-baseline'
import { useDynamicSlideInfo } from '@slidev/client/composables/useSlideInfo.ts'
import { until } from '@vueuse/core'
import { t } from '../i18n'
import { clearSelection, busy, editing, reportError } from '../state'
import { deckApi, type DeckResult } from './useDeckApi'
import { useStudioHistory } from './useSlideSource'

/** Shared by the ribbon and filmstrip. */
export function useDeckActions() {
  const nav = useNav()
  const history = useStudioHistory()

  async function openInsertedPage({ no, total }: DeckResult) {
    const { info } = useDynamicSlideInfo(no)
    busy.value = true
    try {
      // A middle insertion reuses an existing number. Wait for both the new
      // route table and its matching editor source before allowing edits.
      const target = await until(() => {
        if (nav.total.value < total) return
        const route = nav.slides.value[no - 1]
        if (route && info.value?.revision === route.meta.slide.revision) return route
      }).toMatch(Boolean, { timeout: 10000 })
      if (!target) {
        reportError(t('insertedSlideRefresh', { number: no }))
        return
      }
      await target.load()
      await nav.go(no)
    }
    catch (error) { reportError(error) }
    finally { busy.value = false }
  }

  function baseline(no: number) {
    const slide = nav.slides.value[no - 1].meta.slide
    return { filepath: slide.filepath, index: slide.sourceIndex, revision: slide.revision, start: slide.start }
  }

  async function run(action: () => ReturnType<typeof deckApi.insert>, inserted = false) {
    if (busy.value || editing.value)
      return
    const result = await action()
    if (!result)
      return
    history.reset()
    clearSelection()
    if (inserted) {
      await openInsertedPage(result)
      return result
    }
    const path = window.location.pathname.replace(/\/\d+$/, `/${result.no}`)
    window.history.replaceState(null, '', path + window.location.search + window.location.hash)
    nav.go(Math.min(result.no, nav.total.value))
    return result
  }

  async function recover(action: () => Promise<DeckRecoveryResult | null>) {
    if (busy.value || editing.value) return
    const result = await action()
    if (!result) return
    history.reset()
    clearSelection()
    const expected = result.source
    if (!expected) return result // Outside the active import range; still recovered in source.
    busy.value = true
    try {
      const target = await until(() => {
        return nav.slides.value.find(({ meta: { slide } }) =>
          slide.filepath === expected.filepath && slide.sourceIndex === expected.index
          && slide.revision === expected.revision)
      }).toMatch(Boolean, { timeout: 2000 })
      if (!target) {
        reportError(t('recoveredSlideRefresh'))
        return result
      }
      const { info } = useDynamicSlideInfo(target.no)
      const response = await fetch(`${import.meta.env.BASE_URL}__slidev/slides/${target.no}.json`, { cache: 'no-store' })
      if (!response.ok) throw new Error(t('recoveredSlideRefresh'))
      const fresh: SlideInfo = await response.json()
      if (fresh.revision !== expected.revision || fresh.source?.filepath !== expected.filepath
        || fresh.source.index !== expected.index || fresh.source.raw !== expected.raw)
        throw new Error(t('recoveredSlideRefresh'))
      info.value = fresh
      await target.load()
      await nav.go(target.no)
    }
    catch (error) { reportError(error) }
    finally { busy.value = false }
    return result
  }

  return {
    baseline,
    restore: (base: WriteBaseline) => recover(() => deckApi.restore(base)),
    unhide: (base: WriteBaseline) => recover(() => deckApi.unhide(base)),
    add: (after: number, content?: string, frontmatter?: string) => run(() => deckApi.insert(after, baseline(after), content, frontmatter), true),
    duplicate: (no: number) => run(() => deckApi.duplicate(no, baseline(no))),
    remove: (no: number) => run(() => deckApi.remove(no, baseline(no))),
    move: (no: number, to: number, from = baseline(no)) => run(() => deckApi.move(no, to, from, baseline(to))),
  }
}
