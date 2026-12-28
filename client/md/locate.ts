import type { SourceRange, TargetKind } from '../types'
import { tagSignature } from '../../shared/signature'
import { scanTags } from '../../shared/html-scan'
import { maskCodeAndComments, toLines } from './lines'

/**
 * Turns the `data-studio-src` hint stamped onto a rendered element into a line
 * range we can safely rewrite.
 *
 * The hint comes from markdown-it, which sees the slide *after* any custom
 * `setup/transformers.ts` has run. Without transformers those coordinates are
 * the source's own; with them they can drift. So the hint is verified against
 * the real Markdown and, when it does not match, the block is found again by
 * its signature. Editing the wrong lines is the one failure mode that would
 * destroy a user's deck, so this always errs towards returning `null`.
 */

export interface Signature {
  kind: TargetKind
  /** Tag name for html/component blocks. */
  tag?: string
  /**
   * Fingerprint of the opening tag as written. Twelve identical `<Mascot />`
   * elements share a name, so the name alone would let a stale hint confirm
   * against the wrong one.
   */
  sig?: string
  /** Normalised leading text for prose blocks. */
  text?: string
  /**
   * The element shares a Markdown block with siblings, so it does not begin a
   * block of its own.
   */
  nested?: boolean
}

const FENCE = /^\s*(`{3,}|~{3,})/

export function resolveRange(content: string, hint: SourceRange | null, signature: Signature, trustHint = true): SourceRange | null {
  const lines = toLines(content)

  // The generated KaTeX tree contains both MathML and HTML, neither is the source.
  if (signature.kind === 'math') {
    if (!signature.sig) return null
    if (trustHint && hint && inBounds(hint, lines.length)) {
      const block = lines.slice(hint[0], hint[1]).join('\n')
      if (block.trimStart().startsWith('$$') && tagSignature(block) === signature.sig) return hint
    }
    return uniqueMathRange(content, signature.sig)
  }

  if (trustHint && hint && inBounds(hint, lines.length) && matches(lines.slice(hint[0], hint[1]).join('\n'), signature))
    return hint

  // The sweep below can only find a block that starts a line. A nested tag
  // never does, so it would match a *different* element that happens to share
  // this one's signature: the panel would show one element while another was
  // outlined, and Backspace would delete the wrong one.
  if (signature.nested)
    return null

  // HTML siblings can share the same Markdown token with no blank separator.
  // The block sweep cannot count them reliably. A stale hint is only usable
  // when its tag signature occurs once across the entire source.
  if (!trustHint && signature.tag) {
    const candidates = scanTags(content).filter(tag => tag.name.toLowerCase() === signature.tag!.toLowerCase()
      && (!signature.sig || tagSignature(content.slice(tag.start, tag.insertAt)) === signature.sig))
    if (candidates.length !== 1) return null
    const tag = candidates[0]
    return [tag.startLine, tag.endLine]
  }
  const candidates: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (startsBlock(lines, i) && matches(blockText(lines, i), signature))
      candidates.push(i)
  }

  // Exactly one, or none. Choosing the nearest of several identical candidates
  // is a guess, and the whole point of this module is that it does not guess.
  if (candidates.length !== 1)
    return null

  const start = candidates[0]
  return [start, blockEnd(lines, start)]
}

/** Match whole Slidev display blocks, including blank lines and optional highlight metadata. */
function uniqueMathRange(content: string, sig: string): SourceRange | null {
  const lines = toLines(maskCodeAndComments(content))
  let match: SourceRange | null = null
  for (let i = 0; i < lines.length; i++) {
    if (!/^ {0,3}\$\$/.test(lines[i])) continue
    const start = i
    if (!lines[i].trim().slice(2).endsWith('$$')) {
      i++
      while (i < lines.length && !lines[i].trimEnd().endsWith('$$')) i++
      if (i === lines.length) break
    }
    if (tagSignature(lines.slice(start, i + 1).join('\n')) !== sig) continue
    if (match) return null
    match = [start, i + 1]
  }
  return match
}

function inBounds(range: SourceRange, length: number) {
  return range[0] >= 0 && range[1] > range[0] && range[1] <= length
}

function startsBlock(lines: string[], index: number) {
  if (!lines[index].trim())
    return false
  return index === 0 || !lines[index - 1].trim()
}

/** Extent of the block beginning at `start`: up to the next blank line. */
function blockEnd(lines: string[], start: number) {
  if (FENCE.test(lines[start])) {
    const fence = lines[start].match(FENCE)![1]
    for (let i = start + 1; i < lines.length; i++) {
      if (lines[i].trimStart().startsWith(fence))
        return i + 1
    }
    return lines.length
  }
  let i = start
  while (i < lines.length && lines[i].trim())
    i += 1
  return i
}

/** Whether the hinted lines really contain this element, wherever it sits. */
function containsTag(block: string, signature: Signature): boolean {
  const name = (signature.tag ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (!name)
    return false

  const pattern = new RegExp(`<${name}(?:"[^"]*"|'[^']*'|[^>"'])*`, 'gi')
  for (const match of block.matchAll(pattern)) {
    if (!signature.sig || tagSignature(match[0]) === signature.sig)
      return true
  }
  return false
}

function blockText(lines: string[], start: number) {
  return lines.slice(start, blockEnd(lines, start)).join('\n')
}

function matches(block: string, signature: Signature) {
  if (!block.trim())
    return false

  if (signature.tag) {
    // A nested tag does not start its block: `<p>text <code>x</code></p>` puts
    // it mid-line. Confirming the hint means finding the tag inside those
    // lines, which is still a check, not a guess.
    if (signature.nested)
      return containsTag(block, signature)

    const opening = block.trim().match(/^<[A-Za-z][\w.-]*(?:"[^"]*"|'[^']*'|[^>"'])*/)?.[0]
    if (!opening)
      return false
    const tag = opening.match(/^<([A-Za-z][\w.-]*)/)![1]
    if (tag.toLowerCase() !== signature.tag.toLowerCase())
      return false
    return signature.sig ? tagSignature(opening) === signature.sig : true
  }

  if (signature.kind === 'code')
    return /^\s*(?:`{3,}|~{3,})/.test(block)

  if (signature.kind === 'heading' && !/^#{1,6}\s/.test(block.trim()))
    return false
  if (signature.kind === 'list' && !/^\s*(?:[-*+]|\d+[.)])\s/.test(block.trim()))
    return false
  if (signature.kind === 'quote' && !block.trim().startsWith('>'))
    return false

  if (!signature.text)
    return true

  return sharesText(block, signature.text)
}

/**
 * Compares a Markdown block with the text of the element it rendered to.
 *
 * The two are never identical, because the source carries syntax, inline HTML
 * and component tags that the DOM has already resolved, so this asks a weaker
 * question: do the first few words of the rendered text appear in the source?
 * That is specific enough to tell two blocks apart and loose enough to survive
 * `# Ikke bli <span class="red">hacket.</span>`.
 */
function sharesText(block: string, text: string) {
  const source = new Set(words(stripMarkup(block)))
  const probe = words(text).slice(0, 4)
  if (!probe.length)
    return true
  return probe.every(word => source.has(word))
}

function stripMarkup(text: string) {
  return text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[#>*_`~[\]()!|-]/g, ' ')
}

function words(text: string) {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/** Normalises the text of a rendered element into a comparable signature. */
export function normalise(text: string) {
  return words(text).slice(0, 12).join(' ')
}
