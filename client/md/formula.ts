import type { DragPos, SourceRange } from '../types'
import type { Formula } from '../../shared/formula'
import { FORMULA_DEFAULTS, renderFormula } from '../../shared/formula'
import { readComponentString } from './component-fields'
import { DRAG_WRAPPER_PADDING, formatPos, hasSharedDragWrapper, readDrag } from './drag'
import { getBlock, replaceBlock, toLines } from './lines'
import { opensWithTag, parseAttrs, sameAttr, writeAttr } from './tags'

/** Keep TeX readable as an ordinary Vue string prop, including literal backslashes.
 * Encode newlines so a blank line cannot split the Markdown block. */
function encode(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '&#10;').replace(/\$/g, '&#36;')
}

export function formulaSnippet(latex: string, pos: DragPos, fontSize = FORMULA_DEFAULTS.fontSize) {
  const block = '<StudioFormula v-drag="' + formatPos(pos, 'attr') + '" :font-size="' + fontSize + '" />'
  return writeAttr(block, 'latex', encode(latex))
}

/** Reject expressions instead of overwriting an author's bindings with their current values. */
export function readFormula(content: string, range: SourceRange): Formula | null {
  const tag = opensWithTag(getBlock(content, range))
  if (tag?.name !== 'StudioFormula') return null
  const attrs = parseAttrs(tag.attrs)
  const formula = { ...FORMULA_DEFAULTS }
  for (const name of ['latex', 'color', 'align'] as const) {
    const field = readComponentString(content, range, { name, defaultLiteral: JSON.stringify(formula[name]) })
    if (!field.editable) return null
    if (name === 'align') {
      if (field.value !== 'left' && field.value !== 'center' && field.value !== 'right') return null
      formula.align = field.value
    }
    else formula[name] = field.value
  }
  for (const name of ['fontSize', 'opacity', 'displayMode'] as const) {
    const matches = attrs.filter(attr => sameAttr(attr.name, name))
    if (matches.length > 1) return null
    const attr = matches[0]
    if (!attr) continue
    if (name === 'displayMode') {
      if (attr.bound && (attr.value === 'true' || attr.value === 'false')) formula.displayMode = attr.value === 'true'
      else if (attr.bound || attr.value) return null
    }
    else {
      const number = Number(attr.value)
      if (!attr.value?.trim() || !Number.isFinite(number) || (name === 'fontSize' ? number <= 0 : number < 0 || number > 1)) return null
      formula[name] = number
    }
  }
  return formula
}

export function patchFormula(content: string, range: SourceRange, patch: Partial<Formula>) {
  const current = readFormula(content, range)
  if (!current) return content
  if (patch.displayMode !== undefined && patch.displayMode !== current.displayMode
    && renderFormula(patch.latex ?? current.latex, patch.displayMode).error) return content
  let block = getBlock(content, range)
  for (const name of Object.keys(patch) as (keyof Formula)[]) {
    const value = patch[name]
    if (value === undefined || current[name] === value) continue
    const attr = name === 'fontSize' ? 'font-size' : name === 'displayMode' ? 'display-mode' : name
    block = typeof value === 'string'
      ? writeAttr(block, attr, value === '' && name === 'color' ? null : encode(value))
      : writeAttr(block, attr, String(value), { bound: true })
  }
  return replaceBlock(content, range, block)
}

/** A multi-line Slidev opener may carry line highlights and click options. */
export function displayMathSource(block: string): string | null {
  const value = block.trim()
  if (!value.startsWith('$$') || !value.endsWith('$$') || value.length <= 4) return null
  const body = value.slice(2, -2)
  if (body.includes('$$') || (body.includes('\n') && !/^[ \t]*\r?\n/.test(body))) return null
  return body.trim() || null
}

export function pastedFormula(value: string) {
  const text = value.trim()
  const block = displayMathSource(text)
  if (block) return block
  if (/^\$[^$]+\$$/.test(text)) return text.slice(1, -1).trim()
  if ((text.startsWith('\\[') && text.endsWith('\\]')) || (text.startsWith('\\(') && text.endsWith('\\)')))
    return text.slice(2, -2).trim()
  return value
}

/** Keep a single plain v-drag wrapper's position, but never drop authored wrapper options. */
export function conversionSource(content: string, range: SourceRange) {
  const latex = displayMathSource(getBlock(content, range))
  if (!latex || hasSharedDragWrapper(content, range) || renderFormula(latex, true).error) return null
  const drag = readDrag(content, range)
  if (!drag) return { latex, range, position: null }
  if (drag.via !== 'wrapper' || !drag.pos || drag.open === undefined || drag.close === undefined) return null
  const wrapper = opensWithTag(getBlock(content, [drag.open, drag.open + 1]))
  const attrs = parseAttrs(wrapper?.attrs ?? '')
  if (attrs.length !== 1 || attrs[0].raw !== 'pos') return null
  const { x, y, w, rotate } = drag.pos
  const padding = DRAG_WRAPPER_PADDING
  return {
    latex, range: [drag.open, drag.close + 1] as SourceRange,
    position: { x: x + padding, y: y + padding, w: Math.max(1, w - 2 * padding), h: null, rotate },
  }
}

export function replaceDisplayMath(content: string, range: SourceRange, snippet: string) {
  const lines = toLines(content)
  const before = lines[range[0] - 1]?.trim() ? '\n' : ''
  const after = lines[range[1]]?.trim() ? '\n' : ''
  const start = range[0] + Number(!!before)
  return {
    content: replaceBlock(content, range, before + snippet + after),
    range: [start, start + 1] as SourceRange,
  }
}
