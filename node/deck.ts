import type { ResolvedSlidevOptions } from '@slidev/types'
import type { DeckBaseline } from '../shared/write-baseline'
import { checkBaseline, checkedFiles, sourceConflict, writeChecked } from './write-guard'
import type { RawDeck } from './slide-source'
import { joinDeck, prettifyRaw } from './slide-source'
import { StudioError } from '../shared/errors'
import { rememberDeletion } from './deck-recovery'

/**
 * Deck-level operations: everything that changes how many slides there are or
 * what order they are in. Slidev's own `/__slidev/slides/:no.json` endpoint
 * only patches a slide in place, so these rewrite the Markdown file directly
 * and let the file watcher push the result back to the browser.
 */

export type DeckAction =
  | { action: 'insert', after: number, content?: string, frontmatter?: string, note?: string, base: DeckBaseline }
  | { action: 'duplicate', no: number, base: DeckBaseline }
  | { action: 'remove', no: number, base: DeckBaseline }
  | { action: 'move', no: number, to: number, base: DeckBaseline, targetBase: DeckBaseline }

export interface DeckSlideRef {
  no: number
  filepath: string
  index: number
}

export interface DeckResult {
  ok: true
  /** Slide number to focus after the edit. */
  no: number
  total: number
}

/**
 * Maps a presentation slide number to the file and in-file index it lives at.
 * A deck can be spread over several files via `src:` imports, so this walks
 * the loaded data rather than assuming one file.
 */
function locate(options: ResolvedSlidevOptions, no: number): DeckSlideRef {
  const slide = options.data.slides[no - 1]
  if (!slide)
    throw new StudioError('slideNotFound', `Slide ${no} does not exist (deck has ${options.data.slides.length})`, { number: no, total: options.data.slides.length })
  return { no, filepath: slide.source.filepath, index: slide.source.index }
}

function assertNotHeadmatter(options: ResolvedSlidevOptions, ref: DeckSlideRef, what: 'delete' | 'move') {
  if (ref.filepath === options.data.entry.filepath && ref.index === 0)
    throw new StudioError(what === 'delete' ? 'deleteHeadmatter' : 'moveHeadmatter', `Cannot ${what} the first slide of the entry file: its frontmatter is the deck's global configuration.`)
}

const DEFAULT_SLIDE = '# New slide\n'

export async function applyDeckAction(options: ResolvedSlidevOptions, payload: DeckAction): Promise<DeckResult> {
  const total = options.data.slides.length
  const mutate = (ref: DeckSlideRef, mutateSlides: (slides: string[], deck: RawDeck) => string[], target?: DeckSlideRef) => {
    const files = checkedFiles(options)
    if ([...files.values()].some(file => file.markdown.raw !== file.raw)) sourceConflict()
    const check = (ref: DeckSlideRef, baseline: DeckBaseline) => {
      const slide = options.data.slides[ref.no - 1]
      const source = slide.source
      if (!baseline || baseline.revision !== slide.revision || baseline.start !== source.start)
        sourceConflict()
      return checkBaseline(slide, { filepath: baseline.filepath, index: baseline.index, raw: source.raw }, files)
    }
    const { raw, deck, markdown } = check(ref, payload.base)
    if (raw !== markdown.raw) sourceConflict()
    if (target && payload.action === 'move')
      check(target, payload.targetBase)
    const next = mutateSlides(deck.slides.map(s => s.raw), deck)
    const output = joinDeck(next, raw.includes('\r\n') ? '\r\n' : '\n')
    writeChecked(options, ref.filepath, raw, output, files, false)
    return { raw, output }
  }

  switch (payload.action) {
    case 'insert': {
      const anchor = locate(options, clamp(payload.after, 1, total))
      const raw = prettifyRaw(payload.frontmatter, payload.content ?? DEFAULT_SLIDE, payload.note)
      mutate(anchor, (slides) => {
        slides.splice(anchor.index + 1, 0, raw)
        return slides
      })
      return { ok: true, no: Math.min(anchor.no + 1, total + 1), total: total + 1 }
    }

    case 'duplicate': {
      const ref = locate(options, payload.no)
      // The first slide of the entry file carries the deck's own configuration.
      // Copying it verbatim gave the new slide `theme`, `title` and `info` as
      // slide-level frontmatter, which the author then had to clean out by
      // hand, so the copy keeps the body and drops that block.
      const isHeadmatter = ref.filepath === options.data.entry.filepath && ref.index === 0
      mutate(ref, (slides, deck) => {
        const source = slides[ref.index]
        const copy = isHeadmatter ? withoutFrontmatter(deck.slides[ref.index], source) : source
        slides.splice(ref.index + 1, 0, copy)
        return slides
      })
      return { ok: true, no: ref.no + 1, total: total + 1 }
    }

    case 'remove': {
      const ref = locate(options, payload.no)
      assertNotHeadmatter(options, ref, 'delete')
      if (total <= 1)
        throw new StudioError('emptyDeck', 'A deck must keep at least one slide')
      const { raw, output } = mutate(ref, (slides) => {
        slides.splice(ref.index, 1)
        return slides
      })
      rememberDeletion(options, options.data.slides[ref.no - 1].source, raw, output)
      return { ok: true, no: Math.max(1, ref.no - 1), total: total - 1 }
    }

    case 'move': {
      const ref = locate(options, payload.no)
      const target = locate(options, clamp(payload.to, 1, total))
      assertNotHeadmatter(options, ref, 'move')
      if (target.filepath !== ref.filepath)
        throw new StudioError('crossFileMove', 'Cannot move a slide across Markdown files')
      if (target.index === 0 && ref.filepath === options.data.entry.filepath)
        throw new StudioError('moveBeforeHeadmatter', 'Cannot move a slide in front of the deck headmatter')
      mutate(ref, (slides) => {
        const [moved] = slides.splice(ref.index, 1)
        slides.splice(target.index, 0, moved)
        return slides
      }, target)
      return { ok: true, no: target.no, total }
    }
  }
}

/** The slide's body, without the frontmatter block in front of it. */
function withoutFrontmatter(slide: { start: number, contentStart: number } | undefined, raw: string) {
  if (!slide || slide.contentStart <= slide.start)
    return raw
  return raw.split('\n').slice(slide.contentStart - slide.start).join('\n').replace(/^\n+/, '')
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}
