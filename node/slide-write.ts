import type { ResolvedSlidevOptions, SlideInfo, SlidePatch, SourceSlideInfo } from '@slidev/types'
import type { WriteBaseline } from '../shared/write-baseline'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseDocument, Document } from 'yaml'
import { checkBaseline, checkedFiles, locate, sourceConflict, writeChecked } from './write-guard'

interface Parser {
  parseSync: (raw: string, filepath: string) => { slides: SourceSlideInfo[] }
}
let parserPromise: Promise<Parser> | undefined
function loadParser(): Promise<Parser> {
  if (parserPromise) return parserPromise
  const require = createRequire(import.meta.url)
  const cliRequire = createRequire(require.resolve('@slidev/cli/package.json'))
  return parserPromise = import(pathToFileURL(cliRequire.resolve('@slidev/parser')).href)
}

export interface SlideWrite {
  no: number
  base: WriteBaseline
  patch: SlidePatch
}

export async function applySlideWrite(options: ResolvedSlidevOptions, body: SlideWrite): Promise<SlideInfo> {
  const parser = await loadParser()
  const slide = locate(options, body.no)
  const files = checkedFiles(options)
  const { raw, deck, current } = checkBaseline(slide, body.base, files)
  const { filepath, index } = slide.source
  const parsed = parser.parseSync(raw, filepath).slides
  const old = parsed[index]
  if (!old || old.raw !== current.raw) sourceConflict()
  const patch = body.patch
  if (!patch || typeof patch !== 'object' || Array.isArray(patch))
    throw new Error('Invalid slide patch')
  for (const key of ['content', 'note', 'frontmatterRaw'] as const)
    if (patch[key] !== undefined && typeof patch[key] !== 'string')
      throw new Error(`Invalid slide patch: ${key}`)

  let frontmatter = patch.frontmatterRaw ?? old.frontmatterRaw
  const style = old.frontmatterStyle ?? 'frontmatter'
  if (patch.frontmatterRaw !== undefined || patch.frontmatter !== undefined) {
    const doc = frontmatter?.trim() ? parseDocument(frontmatter) : new Document({})
    if (doc.errors.length) throw new Error(`Invalid YAML frontmatter: ${doc.errors.map(e => e.message).join('; ')}`)
    if (patch.frontmatter !== undefined) {
      if (typeof patch.frontmatter !== 'object' || !patch.frontmatter || Array.isArray(patch.frontmatter))
        throw new Error('Invalid frontmatter patch')
      for (const [key, value] of Object.entries(patch.frontmatter)) {
        if (value == null) doc.delete(key)
        else doc.set(key, value)
      }
      frontmatter = doc.toString()
    }
  }
  const content = (patch.content ?? old.contentRaw).trim()
  const note = (patch.note ?? old.note ?? '').trim()
  const fm = frontmatter?.trim()
  const start = fm ? style === 'yaml' ? '```yaml\n' : '---\n' : ''
  const end = fm ? style === 'yaml' ? '\n```\n' : '\n---\n' : ''
  let replacement = fm ? start + fm + end : ''
  replacement += content ? `\n${content}\n` : ''
  if (note) replacement += `\n<!--\n${note}\n-->\n`
  if (!replacement || (style === 'yaml' && fm && !replacement.startsWith('\n')))
    replacement = '\n' + replacement
  // A frontmatter delimiter doubles as the separator. Add/remove the plain
  // separator when changing frontmatter style; leave every other line alone.
  const previousHasDelimiter = current.raw.startsWith('---')
  const nextHasDelimiter = replacement.startsWith('---')
  let from = current.start
  if (index > 0 && previousHasDelimiter !== nextHasDelimiter) {
    if (previousHasDelimiter) replacement = '---\n' + replacement
    else from--
  }
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const output = [
    ...deck.lines.slice(0, from),
    ...replacement.split('\n'),
    ...deck.lines.slice(current.end),
  ].join(eol)
  const nextSlides = parser.parseSync(output, filepath).slides
  const next = nextSlides[index]
  if (!next || nextSlides.length !== parsed.length
    || parsed.some((s, i) => i !== index && s.raw !== nextSlides[i].raw))
    throw new Error('Slide edit would change the surrounding slide boundaries.')
  // These fields can affect the rendered page table. Do not accept another
  // edit against a stale mapping until Slidev has loaded the new structure.
  const sameMapping = ['src', 'hide', 'disabled'].every(key => isDeepStrictEqual(old.frontmatter[key], next.frontmatter[key]))
  writeChecked(options, filepath, raw, output, files, sameMapping)
  const overrides = Object.assign({}, ...[...(slide.importChain ?? [])].reverse().map(s => {
    const { src: _, ...frontmatter } = s.frontmatter
    return frontmatter
  }))
  return {
    ...slide,
    content: next.content,
    note: next.note,
    frontmatterRaw: next.frontmatterRaw,
    revision: next.revision,
    title: next.title,
    level: next.level,
    images: next.images,
    noteHTML: slide.note === next.note ? slide.noteHTML : undefined,
    source: next,
    frontmatter: { ...next.frontmatter, ...overrides },
  }
}
