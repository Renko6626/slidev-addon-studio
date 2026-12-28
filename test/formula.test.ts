// @vitest-environment jsdom
import { resolve } from 'node:path'
import { createApp, nextTick, ref } from 'vue'
import * as vueuse from '@vueuse/core'
import { expect, it, vi } from 'vitest'
import * as formula from '../client/md/formula'
import * as renderer from '../shared/formula'
import * as dom from '../client/dom'
import * as elements from '../client/md/elements'
import * as state from '../client/state'
import * as i18n from '../client/i18n'
import { readDrag } from '../client/md/drag'
import { captureBlock, insertCopiedBlock } from '../client/md/clipboard'
import { canWriteLayer } from '../client/md/layers'
import { describeTarget } from '../client/selection-target'
import { importDisplayMath } from '../client/actions'
import { tagSignature } from '../shared/signature'
import { loadVueComponent } from './sfc'

const position = { x: 60, y: 90, w: 400, h: null, rotate: 12 }

it('round-trips aligned TeX as one movable component without changing neighbouring source or dynamic bindings', () => {
  const latex = '\\begin{aligned}\nx&<y\\\\\n\ny&=\\text{"A"}\\end{aligned}'
  const block = formula.formulaSnippet(latex, position)
  expect(block.split('\n')).toHaveLength(1)
  expect(formula.readFormula(block, [0, 1])?.latex).toBe(latex)
  expect(canWriteLayer(block, [0, 1])).toBe(true)
  const styled = formula.patchFormula(block + '\n\nNext', [0, 1], { displayMode: false, opacity: 0.5, color: '#123456', align: 'left' })
  expect(styled.endsWith('\n\nNext')).toBe(true)
  const copy = insertCopiedBlock(styled, captureBlock(styled, [0, 1], { page: 1, deck: '', tag: 'StudioFormula' }), 20)
  expect(formula.readFormula(copy.content, copy.range)).toMatchObject({ latex, displayMode: false, opacity: 0.5, color: '#123456', align: 'left' })
  expect(readDrag(copy.content, copy.range)?.pos).toEqual({ ...position, x: 80, y: 110 })
  for (const dynamic of ['<StudioFormula :latex="equation" />', '<StudioFormula :font-size="size" />', '<StudioFormula v-bind="config" />'])
    expect(formula.patchFormula(dynamic, [0, 1], { latex: 'x' })).toBe(dynamic)
})

it('keeps binding-like text in literal LaTeX editable while protecting dynamic arguments', () => {
  const latex = 'f :[0,1] \\to \\mathbb R'
  const block = formula.formulaSnippet(latex, position)
  expect(formula.readFormula(block, [0, 1])?.latex).toBe(latex)
  const next = formula.patchFormula(block, [0, 1], { latex: '\\text{use v-bind here}', fontSize: 36 })
  expect(formula.readFormula(next, [0, 1])).toMatchObject({ latex: '\\text{use v-bind here}', fontSize: 36 })
  for (const binding of ['v-bind="props"', ':[key]="value"', 'v-bind:[key]="value"'])
    expect(formula.readFormula('<StudioFormula ' + binding + ' latex="x" />', [0, 1])).toBeNull()
})

it('refuses an incompatible math style without changing the saved equation', () => {
  for (const latex of ['x\\tag{1}', '\\begin{align}x&=y\\end{align}', '\\begin{equation}a+b\\end{equation}']) {
    const block = formula.formulaSnippet(latex, position)
    expect(renderer.renderFormula(latex, true).error).toBe('')
    expect(formula.patchFormula(block, [0, 1], { displayMode: false })).toBe(block)
  }
  const block = formula.formulaSnippet('x^2', position)
  const inline = formula.patchFormula(block, [0, 1], { displayMode: false })
  expect(formula.readFormula(inline, [0, 1])?.displayMode).toBe(false)
})

it('rebinds a reused display equation after unrelated edits only while its source is unique', () => {
  for (const math of ['$$x$$', '$$\nx^2\n\n+y\n$$']) {
    const el = document.createElement('div')
    const length = math.split('\n').length
    Object.assign(el.dataset, { studioSrc: '0,' + length, studioKind: 'math', studioSig: tagSignature(math) })
    const pick = (source: string) => describeTarget(el, 1, source).range
    expect(pick(math + '\n\nA')).toEqual([0, length])
    expect(pick(math + '\n\nB')).toEqual([0, length])
    const shifted = 'Heading\n\n' + math + '\n\nB'
    expect(pick(shifted)).toEqual([2, length + 2])
    expect(pick(shifted)).toEqual([2, length + 2])
    expect(pick(shifted + '\n\n' + math)).toBeNull()
    expect(pick('~~~tex\n' + math + '\n~~~')).toBeNull()
    expect(pick('<!--\n' + math + '\n-->')).toBeNull()
    expect(pick(shifted.replace('x', 'z'))).toBeNull()
  }
})

it('converts only the signed display math range, leaving inline math and Slidev highlights intact', async () => {
  const math = '$$\n\\int_0^1 x^2\\,dx\n$$'
  const source = 'Intro $x$\n' + math + '\nNext'
  const el = document.createElement('div')
  Object.assign(el.dataset, { studioSrc: '1,4', studioKind: 'math', studioSig: tagSignature(math) })
  const target = describeTarget(el, 1, source)
  expect(target.range).toEqual([1, 4])
  const commit = vi.fn()
  state.selection.value = target
  try {
    await importDisplayMath({ no: () => 1, content: () => source, commit, canvas: {
      boxOf: () => ({ x: 48, y: 100, w: 360, h: 55 }), originOf: () => ({ x: 8, y: 10 }),
    } } as any, target)
    const [after, , options] = commit.mock.calls[0]
    expect(after).toMatch(/^Intro \$x\$\n\n<StudioFormula .+ \/>\n\nNext$/)
    expect(options.expectedTarget.range).toEqual([2, 3])
    expect(formula.readFormula(after, [2, 3])?.latex).toBe('\\int_0^1 x^2\\,dx')
    expect(readDrag(after, [2, 3])?.pos).toEqual({ x: 40, y: 90, w: 360, h: null, rotate: 0 })
    expect(describeTarget(el, 1, source.replace('x^2', 'x^3')).range).toBeNull()
  }
  finally { state.clearSelection() }
  expect(formula.conversionSource('$$ {1|2}\nx+y\n$$', [0, 3])).toBeNull()
  expect(formula.conversionSource('$$\\unknownmacro{x}$$', [0, 1])).toBeNull()
  expect(formula.conversionSource('<v-drag pos="10,20,300,_">\n\n$$x$$\n\n</v-drag>', [2, 3]))
    .toMatchObject({ range: [0, 5], position: { x: 14, y: 24, w: 292 } })
  expect(formula.pastedFormula('$x$')).toBe('x')
  expect(formula.pastedFormula('$$x$$')).toBe('x')
  expect(formula.pastedFormula('\\[x\\]')).toBe('x')
})

it('previews a new equation locally, keeps the last valid result, and applies once on a blank slide', async () => {
  document.body.innerHTML = '<div id="slide-content"><div data-slidev-no="1"></div></div><div id="editor"></div>'
  const studio = { no: () => 1, content: () => '', commit: vi.fn(), selectInserted: vi.fn(),
    canvas: { slideWidth: ref(960), slideHeight: ref(540) } }
  const Editor = loadVueComponent(resolve('client/ui/FormulaEditor.vue'), {
    '@vueuse/core': vueuse, '../context': { useStudio: () => studio }, '../md/formula': formula, '../dom': dom,
    '../../shared/formula': renderer, '../i18n': i18n, '../md/elements': elements, '../state': state,
    '../../styles/formula.css': {},
  })
  const cancel = vi.fn()
  const baseline = { no: 1, base: { raw: '', filepath: 'slides.md', index: 0 } }
  const app = createApp(Editor, { target: null, baseline, saving: false, onCancel: cancel })
  try {
    const editor = app.mount('#editor') as unknown as { apply: () => Promise<void> }
    const area = document.querySelector('textarea')!
    const enter = async (value: string) => {
      area.value = value
      area.dispatchEvent(new Event('input'))
      await nextTick()
    }
    await enter('\\frac{a}{b}')
    const preview = document.querySelector('.studio-formula-live')!
    const html = preview.innerHTML
    expect(html).toContain('katex-display')
    await enter('\\frac{a')
    expect(preview.innerHTML).toBe(html)
    expect(document.querySelector('[role=alert]')).not.toBeNull()
    await expect(editor.apply()).rejects.toThrow()
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(cancel).toHaveBeenCalledOnce()
    expect(studio.commit).not.toHaveBeenCalled()
    await enter('x^2')
    await editor.apply()
    expect(studio.commit).toHaveBeenCalledOnce()
    expect(studio.commit.mock.calls[0][2].baseline).toEqual(baseline)
    expect(studio.selectInserted).toHaveBeenCalledWith('StudioFormula', [0, 1])
  }
  finally { app.unmount(); document.body.replaceChildren() }
})
