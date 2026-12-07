import type { ResolvedSlidevOptions, SlidevMarkdown, SlidevData, SourceSlideInfo } from '@slidev/types'
import type { DeckRecoveryAction, DeckRecoveryResult, DeckRecoveryState, RecoverablePage } from '../shared/deck-recovery'
import type { WriteBaseline } from '../shared/write-baseline'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { parseDocument } from 'yaml'
import { checkedFiles, sourceConflict, writeChecked } from './write-guard'
import { splitDeck } from './slide-source'

interface DeletedPage {
  page: RecoverablePage
  original: string
  after: string
}

// One deletion per dev server, surviving browser reloads but not a restart.
const deleted = new WeakMap<ResolvedSlidevOptions, DeletedPage>()

function page(source: SourceSlideInfo): RecoverablePage {
  return { filepath: source.filepath, index: source.index, raw: source.raw, line: source.start + 1, title: source.title }
}

function hiddenFlags(source: SourceSlideInfo) {
  return (['hide', 'disabled'] as const).filter(key => !!source.frontmatter[key])
}

export function rememberDeletion(options: ResolvedSlidevOptions, source: SourceSlideInfo, original: string, after: string) {
  deleted.set(options, { page: page(source), original, after })
}

function recoveryState(options: ResolvedSlidevOptions, markdownFiles: SlidevData['markdownFiles']): DeckRecoveryState {
  return {
    deleted: deleted.get(options)?.page ?? null,
    hidden: Object.values(markdownFiles).flatMap(markdown => markdown.slides.flatMap(source => {
      const flags = hiddenFlags(source)
      return flags.length ? [{ ...page(source), flags }] : []
    })),
  }
}

export function deckRecoveryState(options: ResolvedSlidevOptions): DeckRecoveryState {
  return recoveryState(options, options.data.markdownFiles)
}

interface Parser {
  parseSync: (raw: string, filepath: string) => SlidevMarkdown
}
let parserPromise: Promise<Parser> | undefined
function loadParser(): Promise<Parser> {
  if (parserPromise) return parserPromise
  const require = createRequire(import.meta.url)
  const cliRequire = createRequire(require.resolve('@slidev/cli/package.json'))
  return parserPromise = import(pathToFileURL(cliRequire.resolve('@slidev/parser')).href)
}

function sameSource(a: WriteBaseline | undefined, b: WriteBaseline | undefined) {
  return !!a && !!b && a.filepath === b.filepath && a.index === b.index && a.raw === b.raw
}

function inImportRange(options: ResolvedSlidevOptions, source: WriteBaseline) {
  if (source.filepath === options.data.entry.filepath) return true
  // Slidev's loaded import sources include hidden slides selected by src ranges.
  return Object.values(options.data.markdownFiles).some(file => file.slides.some(slide =>
    slide.imports?.some(imported => imported.filepath === source.filepath && imported.index === source.index)))
}

export async function applyDeckRecovery(options: ResolvedSlidevOptions, action: DeckRecoveryAction): Promise<DeckRecoveryResult> {
  const parser = await loadParser()
  const files = checkedFiles(options)
  if ([...files.values()].some(file => file.markdown.raw !== file.raw)) sourceConflict()

  const base = action.base
  if (!base || typeof base.raw !== 'string' || typeof base.filepath !== 'string' || !Number.isInteger(base.index))
    sourceConflict()
  const file = files.get(base.filepath)
  if (!file) sourceConflict()

  let output: string
  let recovering: DeletedPage | undefined
  if (action.action === 'restore') {
    recovering = deleted.get(options)
    if (!recovering || !sameSource(base, recovering.page) || file.raw !== recovering.after)
      sourceConflict()
    output = recovering.original
  }
  else if (action.action === 'unhide') {
    const source = file.markdown.slides[base.index]
    const deck = splitDeck(file.raw)
    const target = deck.slides[base.index]
    if (!target || !source || !sameSource(base, source) || target.raw !== base.raw)
      sourceConflict()
    const parsed = parser.parseSync(file.raw, base.filepath).slides[base.index]
    if (!parsed || parsed.raw !== base.raw || !hiddenFlags(parsed).length || !parsed.frontmatterRaw)
      sourceConflict()

    // Change visibility keys in the YAML document, preserving the original
    // delimiter style (--- or fenced yaml), body, notes, and adjacent pages.
    const doc = parseDocument(parsed.frontmatterRaw)
    if (doc.errors.length) throw new Error('Invalid YAML frontmatter')
    for (const flag of hiddenFlags(parsed)) doc.set(flag, false)
    const start = target.raw.indexOf(parsed.frontmatterRaw)
    if (start < 0) sourceConflict()
    const prefix = parsed.frontmatterStyle === 'yaml' ? '\n' : ''
    const replacement = target.raw.slice(0, start) + prefix + doc.toString() + target.raw.slice(start + parsed.frontmatterRaw.length)
    const eol = file.raw.includes('\r\n') ? '\r\n' : '\n'
    output = [...deck.lines.slice(0, target.start), ...replacement.split('\n'), ...deck.lines.slice(target.end)].join(eol)
    const next = parser.parseSync(output, base.filepath).slides
    if (next.length !== deck.slides.length || !next[base.index] || hiddenFlags(next[base.index]).length
      || deck.slides.some((s, i) => i !== base.index && s.raw !== next[i].raw))
      sourceConflict()
  }
  else {
    throw new Error('Invalid deck recovery action')
  }

  const updated = parser.parseSync(output, base.filepath)
  const source = updated.slides[base.index]
  if (!source) sourceConflict()
  const focus = !source.frontmatter.src && (recovering || inImportRange(options, base)) ? source : null
  writeChecked(options, base.filepath, file.raw, output, files, false)
  if (recovering) deleted.delete(options)
  return {
    ok: true,
    source: focus ? { ...page(focus), revision: focus.revision } : null,
    state: recoveryState(options, { ...options.data.markdownFiles, [base.filepath]: updated }),
  }
}
