import type { SourceRange } from '../types'

/**
 * Line-level surgery on a slide's Markdown content.
 *
 * Studio never rewrites a whole slide: it replaces the exact lines a block
 * occupies. That keeps diffs small and leaves the rest of the slide, including
 * formatting the user cares about, untouched.
 */

export function toLines(content: string) {
  return content.split(/\r?\n/)
}

/** Hide fenced examples and comments without shifting source offsets or line numbers. */
export function maskCodeAndComments(content: string) {
  let fence = ''
  return content.split('\n').map(line => {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1]
    if (mark && (!fence || mark[0] === fence[0] && mark.length >= fence.length)) { fence = fence ? '' : mark; return line.replace(/./g, ' ') }
    return fence ? line.replace(/./g, ' ') : line
  }).join('\n').replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ' '))
}

export function getBlock(content: string, range: SourceRange): string {
  return toLines(content).slice(range[0], range[1]).join('\n')
}

export function replaceBlock(content: string, range: SourceRange, next: string): string {
  const lines = toLines(content)
  lines.splice(range[0], range[1] - range[0], ...toLines(next))
  return lines.join('\n')
}

export function removeBlock(content: string, range: SourceRange): string {
  const lines = toLines(content)
  lines.splice(range[0], range[1] - range[0])
  // Collapse the hole left behind so we do not accumulate blank lines.
  while (lines[range[0]] === '' && lines[range[0] - 1] === '')
    lines.splice(range[0], 1)
  return lines.join('\n')
}

export function insertAfter(content: string, range: SourceRange, text: string): string {
  const lines = toLines(content)
  lines.splice(range[1], 0, '', ...toLines(text.trim()))
  return lines.join('\n')
}

const RE_ITEM = /^(\s*)([-*+]|\d+[.)])\s+/

/**
 * The lines one list item owns: its own, and anything nested under it.
 *
 * Studio maps an item to the single line it is written on, which is right for
 * selecting and editing it. It is not the right unit to copy: a bullet
 * with sub-bullets is one thing to the person looking at it, and leaving the
 * children behind would re-parent them onto whatever ends up above them.
 */
export function listItemUnit(content: string, start: number): SourceRange | null {
  const lines = toLines(content)
  const own = lines[start]?.match(RE_ITEM)
  if (!own)
    return null

  const indent = own[1].length
  let end = start + 1
  while (end < lines.length) {
    const line = lines[end]
    // A blank line ends the list, so it ends the item too.
    if (!line.trim())
      break
    const deeper = (line.match(/^\s*/)?.[0].length ?? 0) > indent
    if (!deeper)
      break
    end++
  }

  return [start, end]
}

/**
 * A copy of a list item, directly under it.
 *
 * Not `insertAfter`: that leaves a blank line, which is what separates two
 * blocks and what ends a list. Used on an item it split the list in two and
 * stripped the copy's indentation, so a sub-bullet came back as a top level
 * one under a different parent.
 */
export function duplicateListItem(content: string, start: number): string | null {
  const unit = listItemUnit(content, start)
  if (!unit)
    return null
  const lines = toLines(content)
  lines.splice(unit[1], 0, ...lines.slice(unit[0], unit[1]))
  return lines.join('\n')
}

export function append(content: string, text: string): string {
  const body = content.replace(/\s+$/, '')
  return `${body}\n\n${text.trim()}\n`
}

const RE_FENCE = /^\s*(?:```|~~~)/
const RE_OPEN = /<([A-Za-z][\w.-]*)(?:\s[^>]*?)?>/g
const RE_CLOSE = /<\/([A-Za-z][\w.-]*)\s*>/g
const RE_SELF_CLOSING = /<[A-Za-z][\w.-]*(?:\s[^>]*?)?\/>/g
const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'track', 'wbr', 'area', 'base', 'col', 'embed', 'param'])

/** How much this line opens (positive) or closes (negative) block markup. */
function tagDelta(line: string): number {
  const withoutSelfClosing = line.replace(RE_SELF_CLOSING, '')
  const opened = [...withoutSelfClosing.matchAll(RE_OPEN)]
    .filter(m => !VOID_TAGS.has(m[1].toLowerCase())).length
  const closed = [...withoutSelfClosing.matchAll(RE_CLOSE)].length
  return opened - closed
}

/**
 * Where the block starting at `start` ends.
 *
 * A blank line usually separates two blocks, but not every blank line does: a
 * `<v-clicks>` wrapper and a fenced code block both contain them. Treating
 * every blank line as a boundary would truncate multiline blocks.
 */
export function endOfBlock(lines: string[], start: number): number {
  let depth = 0
  let fenced = false
  let i = start
  for (; i < lines.length; i++) {
    const line = lines[i]
    if (RE_FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced)
      continue
    if (!line.trim() && depth <= 0)
      break
    depth += tagDelta(line)
  }
  return i
}

/**
 * Removes a pair of wrapper tag lines around a block and the blank lines that
 * only existed to separate the block from them.
 *
 * Wrapping writes five lines where there was one; unwrapping has to take all
 * four back, or every animation toggled on and off again would leave the deck
 * a little more padded than before.
 *
 * Returns the new content and how many lines vanished above the block, which
 * callers need to keep their ranges pointing at the right place.
 */
export function unwrap(content: string, open: number, close: number): { content: string, removedAbove: number } {
  const lines = toLines(content)
  let removedAbove = 0

  const isBlank = (index: number) => lines[index] !== undefined && !lines[index].trim()

  lines.splice(close, 1)
  if (isBlank(close - 1) && (isBlank(close) || close >= lines.length))
    lines.splice(close - 1, 1)

  lines.splice(open, 1)
  removedAbove += 1
  if (isBlank(open) && (isBlank(open - 1) || open === 0)) {
    lines.splice(open, 1)
    removedAbove += 1
  }

  return { content: lines.join('\n'), removedAbove }
}
