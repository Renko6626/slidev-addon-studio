// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type Ref } from 'vue'
import { useSelectionRebind } from '../client/composables/useSelectionRebind'
import { describeTarget } from '../client/selection-target'
import { busy, clearSelection, lastError, selection, staleSelection, studioOpen } from '../client/state'
import { readDrag, writeDrag } from '../client/md/drag'
import { geometryElement, promotionInsets } from '../client/geometry'
import { useTransformGizmo } from '../client/composables/useTransformGizmo'
import { freePosition } from '../client/actions'
import { useTextEditor } from '../client/composables/useTextEditor'
import { useSlideSource, useStudioHistory } from '../client/composables/useSlideSource'
import { createTargetResolver } from '../client/selection-target'
import { action } from '../client/i18n'
import type { StudioContext } from '../client/context'
import { createRequire } from 'node:module'
import type MarkdownIt from 'markdown-it'
import { studioMarkdownSetup } from '../node/markdown-source'
import { editing, snapEnabled } from '../client/state'

const slide = vi.hoisted(() => ({ info: null as any }))
vi.mock('@slidev/client/composables/useSlideInfo.ts', () => ({ useDynamicSlideInfo: () => ({ info: slide.info }) }))

const require = createRequire(import.meta.url)
const md = new (createRequire(require.resolve('@slidev/cli/package.json'))('markdown-it') as typeof MarkdownIt)({ html: true })
studioMarkdownSetup(md)

// Use the real source annotations; simulate only Slidev's VDrag Vue component.
function render(host: Element, content: string) {
  host.innerHTML = md.render(content)
  for (const drag of host.querySelectorAll('v-drag')) {
    const div = document.createElement('div')
    div.dataset.dragId = 'wrapper'
    div.className = 'p-1'
    div.style.position = 'absolute'
    div.append(...drag.childNodes)
    drag.replaceWith(div)
  }
}

const pos = { x: 10, y: 20, w: 100, h: null, rotate: 0 }
const heading = (line: number) => `<h1 data-studio-src="${line},${line + 1}" data-studio-kind="heading">Title</h1>`
const wrapper = (line: number) => `<div data-drag-id="new" class="p-1" style="position:absolute">${heading(line)}</div>`
let scope = effectScope()

function setup(duplicate = false) {
  const source = ref(duplicate ? '# Title\n\n# Title' : '# Title')
  document.body.innerHTML = '<div id="slide-content"><div data-slidev-no="1"></div></div>'
  const host = document.querySelector('[data-slidev-no]')!
  host.innerHTML = heading(0) + (duplicate ? heading(2) : '')
  studioOpen.value = true
  scope = effectScope()
  const api = scope.run(() => useSelectionRebind(() => 1, () => source.value))!
  const original = host.querySelector('h1')!
  selection.value = describeTarget(original, 1, source.value)
  const after = writeDrag(source.value, [0, 1], pos)
  const token = api.beginWrite(after)
  return { source, host, original, after, token, api, render: () => { host.innerHTML = wrapper(2) + (duplicate ? heading(6) : '') } }
}

afterEach(() => {
  scope.stop()
  vi.unstubAllGlobals()
  useStudioHistory().reset()
  clearSelection()
  editing.value = false
  snapEnabled.value = true
  studioOpen.value = false
  busy.value = false
  lastError.value = null
  document.body.replaceChildren()
})

it.each([false, true])('waits for new wrapper across an unmount gap (duplicate=%s)', async duplicate => {
  const s = setup(duplicate)
  s.source.value = s.after
  const done = s.api.finishWrite(s.token)
  await nextTick()
  expect(selection.value?.el).toBe(s.original)
  expect(selection.value?.range).toEqual([0, 1])
  s.host.replaceChildren()
  await nextTick()
  expect(staleSelection.value).toBe(false)
  s.render()
  await done
  expect(selection.value?.el).toBe(s.host.querySelector('h1'))
  expect(selection.value?.range).toEqual([2, 3])
  expect(selection.value?.positioned).toBe(true)
  expect(lastError.value).toBeNull()
})

it('accepts the rendered wrapper when HMR arrives before the response', async () => {
  const s = setup(true)
  s.render()
  await nextTick()
  s.source.value = s.after
  await s.api.finishWrite(s.token)
  expect(selection.value?.el).toBe(s.host.querySelector('h1'))
  expect(selection.value?.range).toEqual([2, 3])
})

it('rejects an external revision while waiting for our replacement', async () => {
  const s = setup(true)
  s.source.value = s.after
  const done = s.api.finishWrite(s.token)
  await nextTick()
  s.source.value += '\n\nExternal'
  s.render()
  await done
  expect(selection.value).toBeNull()
  expect(staleSelection.value).toBe(true)
})

it('does not trust stale duplicate annotations after an external edit', () => {
  const s = setup(true)
  s.api.cancelWrite(s.token)
  s.source.value = '# Title'
  expect(selection.value).toBeNull()
  for (const el of s.host.querySelectorAll('h1'))
    expect(describeTarget(el, 1, s.source.value).range).toBeNull()
})


function fixture(content: string, current: Ref<string> = ref(content)) {
  document.body.innerHTML = '<div id="slide-content"><div data-slidev-no="1"></div></div>'
  const host = document.querySelector('[data-slidev-no]')!
  render(host, content)
  studioOpen.value = true
  snapEnabled.value = false
  scope = effectScope()
  const api = scope.run(() => useSelectionRebind(() => 1, () => current.value))!
  selection.value = describeTarget(host.querySelector<HTMLElement>('[data-studio-src]')!, 1, current.value)
  const commit: StudioContext['commit'] = async (next, _, options) => {
    const token = api.beginWrite(next)
    current.value = next
    await nextTick()
    render(host, next)
    await api.finishWrite(token, options)
  }
  return { host, source: current, api, commit }
}

function mouse(type: string, x: number, y: number) {
  return new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }) as unknown as PointerEvent
}

function gizmoFor(s: ReturnType<typeof fixture>, boxOf: (el: HTMLElement) => { x: number, y: number, w: number, h: number }) {
  const canvas = {
    boxOf, originOf: () => ({ x: 20, y: 10 }), scale: ref(1),
    rect: ref({ left: 0, top: 0, width: 960, height: 540 }), slideWidth: ref(960), slideHeight: ref(540),
  } as unknown as StudioContext['canvas']
  const gizmo = scope.run(() => useTransformGizmo({
    canvas, commit: s.commit, getTarget: () => selection.value, getContent: () => s.source.value, getNo: () => 1,
    baseline: () => ({ no: 1, base: { filepath: 'slides.md', index: 0, raw: s.source.value } }),
    selectThrough: () => {},
  }))!
  return { canvas, gizmo }
}

it('uses the same padding and margin compensation for button and first drag', async () => {
  const s = fixture('# Title')
  const old = selection.value!
  old.el.style.cssText = 'margin:6px 3px 8px -2px'
  const box = { x: 100, y: 80, w: 400, h: 36 }
  const { canvas, gizmo } = gizmoFor(s, () => box)
  expect(promotionInsets(old, s.source.value)).toEqual({ left: 2, top: 10, right: 7, bottom: 12 })
  await freePosition({ no: () => 1, content: () => s.source.value, canvas, commit: s.commit } as StudioContext, old)
  const button = readDrag(s.source.value, selection.value!.range!)!.pos!
  expect(button).toEqual({ x: 78, y: 60, w: 409, h: null, rotate: 0 })

  // Return to the actual unwrapped content and begin a fresh gesture.
  clearSelection()
  s.source.value = '# Title'
  render(s.host, s.source.value)
  selection.value = describeTarget(s.host.querySelector('h1')!, 1, s.source.value)
  selection.value.el.style.cssText = old.el.style.cssText
  gizmo.startMove(mouse('pointerdown', 100, 80))
  window.dispatchEvent(mouse('pointermove', 120, 95))
  window.dispatchEvent(mouse('pointerup', 120, 95))
  await vi.waitFor(() => { expect(busy.value).toBe(false); expect(selection.value?.sourceSnapshot).toBe(s.source.value) })
  expect(readDrag(s.source.value, selection.value!.range!)?.pos).toEqual({ ...button, x: button.x + 20, y: button.y + 15 })
})

it('measures the margin in the new wrapper rather than using an old sibling rule', () => {
  const s = fixture('# Title\n\nParagraph')
  const style = document.createElement('style')
  style.textContent = 'p {margin-top:16px} h1 + p {margin-top:-8px}'
  s.host.append(style)
  const paragraph = s.host.querySelector('p')!
  selection.value = describeTarget(paragraph, 1, s.source.value)
  expect(getComputedStyle(paragraph).marginTop).toBe('-8px')
  expect(promotionInsets(selection.value, s.source.value).top).toBe(20)
})

it('uses the wrapper for the selection, vertical auto-height resize preview and write', async () => {
  const s = fixture(writeDrag('# Title', [0, 1], pos))
  const target = selection.value!
  const wrapper = target.el.parentElement!
  const boxes = vi.fn((el: HTMLElement) => el === wrapper ? { x: 30, y: 30, w: 100, h: 50 } : { x: 34, y: 34, w: 92, h: 30 })
  const { gizmo } = gizmoFor(s, boxes)
  expect(geometryElement(target, s.source.value)).toBe(wrapper)
  expect(createTargetResolver(() => 1, () => s.source.value).targetFrom(wrapper)?.el).toBe(target.el)
  gizmo.startResize(mouse('pointerdown', 80, 80), 's')
  window.dispatchEvent(mouse('pointermove', 80, 110))
  expect(boxes.mock.calls[0][0]).toBe(wrapper)
  expect(gizmo.preview.value).toEqual({ x: 30, y: 30, w: 100, h: 80 })
  expect(wrapper.style.height).toBe('80px')
  expect(target.el.style.height).toBe('')
  window.dispatchEvent(mouse('pointerup', 80, 110))
  await vi.waitFor(() => { expect(busy.value).toBe(false); expect(selection.value?.sourceSnapshot).toBe(s.source.value) })
  expect(readDrag(s.source.value, selection.value!.range!)?.pos).toEqual({ ...pos, h: 80 })
  expect(geometryElement(selection.value!, s.source.value)).toBe(s.host.querySelector('[data-drag-id]'))
})

it('rotates around the wrapper centre and keeps a rotated resize anchor', async () => {
  const s = fixture(writeDrag('# Title', [0, 1], { ...pos, h: 50, rotate: 90 }))
  const wrapper = selection.value!.el.parentElement!
  const { gizmo } = gizmoFor(s, el => el === wrapper ? { x: 30, y: 30, w: 100, h: 50 } : { x: 34, y: 34, w: 92, h: 30 })
  gizmo.startResize(mouse('pointerdown', 80, 105), 'e')
  window.dispatchEvent(mouse('pointermove', 80, 125))
  expect(gizmo.preview.value).toEqual({ x: 20, y: 40, w: 120, h: 50 })
  expect(wrapper.style.transform).toBe('rotate(90deg)')
  window.dispatchEvent(mouse('pointerup', 80, 125))
  await vi.waitFor(() => { expect(busy.value).toBe(false); expect(selection.value?.sourceSnapshot).toBe(s.source.value) })
  expect(readDrag(s.source.value, selection.value!.range!)?.pos).toEqual({ x: 0, y: 30, w: 120, h: 50, rotate: 90 })
})

it.each(['# Title', 'Paragraph'])('rebinds positioned native text after rich HTML conversion: %s', async markdown => {
  const s = fixture(writeDrag(markdown, [0, 1], pos))
  const old = selection.value!
  const text = scope.run(() => useTextEditor({ content: () => s.source.value, commit: s.commit, no: () => 1 }))!
  editing.value = true
  expect(text.start(old, `<p>${old.el.textContent}</p>`, true, () => {})).toBe(true)
  await text.run('color', '#ff0000')
  await text.apply()
  expect(selection.value?.el).not.toBe(old.el)
  expect(selection.value?.kind).toBe('html')
  expect(selection.value?.tag).toBe(markdown.startsWith('#') ? 'h1' : 'p')
  expect(selection.value?.range).toEqual([2, 3])
  expect(readDrag(s.source.value, selection.value!.range!)?.pos).toEqual(pos)
  expect(selection.value?.el.querySelector('span')?.style.color).toBe('rgb(255, 0, 0)')
  expect(lastError.value).toBeNull()
})

it('undoes and redoes free positioning with the real history and selection transaction', async () => {
  const content = '# Title\n\n# Title'
  const info = (text: string) => ({ content: text, source: { contentRaw: text, raw: text, filepath: 'slides.md', index: 0 } })
  slide.info = ref(info(content))
  const source = useSlideSource(1)
  const s = fixture(content, source.content)
  const history = useStudioHistory(s.api.replayContent)
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const next = JSON.parse(String(init.body)).patch.content
    // HTTP response arrives first; the old DOM is removed in a separate batch.
    setTimeout(() => { s.host.replaceChildren(); setTimeout(() => render(s.host, next), 10) }, 10)
    return Response.json(info(next))
  }))
  const after = writeDrag(content, [0, 1], pos)
  const token = s.api.beginWrite(after)
  await source.setContent(after, action('actionFreePosition'))
  await s.api.finishWrite(token)
  expect(selection.value?.range).toEqual([2, 3])
  await history.undo()
  expect(source.content.value).toBe(content)
  expect(selection.value?.el).toBe(s.host.querySelector('h1'))
  expect(selection.value?.range).toEqual([0, 1])
  expect(selection.value?.positioned).toBe(false)
  await history.redo()
  expect(source.content.value).toBe(after)
  expect(selection.value?.el).toBe(s.host.querySelector('h1'))
  expect(selection.value?.range).toEqual([2, 3])
  expect(selection.value?.positioned).toBe(true)
  expect(lastError.value).toBeNull()
})

it('remembers newly rendered siblings so an external duplicate edit still cannot be guessed', async () => {
  const s = setup(true)
  s.source.value = s.after
  s.render()
  await s.api.finishWrite(s.token)
  const headings = [...s.host.querySelectorAll('h1')]
  // The sibling was never clicked between the successful write and this edit.
  s.source.value = '# Title'
  expect(selection.value).toBeNull()
  for (const el of headings) expect(describeTarget(el, 1, s.source.value).range).toBeNull()
})

it('does not turn one child of a shared authored wrapper into a second position', () => {
  const before = '<v-drag pos="10,20,100,_">\n\n# Title\n\nParagraph\n\n</v-drag>'
  const s = fixture(before)
  expect(selection.value?.nested).toBe(true)
  expect(writeDrag(before, [2, 3], pos)).toBe(before)
  expect(createTargetResolver(() => 1, () => s.source.value).targetFrom(s.host.querySelector('[data-drag-id]'))).toBeNull()
})

it('waits for the old wrapper to disappear when undoing free position', async () => {
  const before = '# Title'
  const s = fixture(writeDrag(before, [0, 1], pos))
  const old = selection.value!.el
  const undo = s.api.replayContent(1, before, action('actionFreePosition'), async () => {
    s.source.value = before
    // The line annotation is updated before the old wrapper is removed.
    old.dataset.studioSrc = '0,1'
  })
  await nextTick()
  await nextTick()
  expect(selection.value?.range).toEqual([2, 3])
  render(s.host, before)
  await undo
  expect(selection.value?.el).toBe(s.host.querySelector('h1'))
  expect(selection.value?.range).toEqual([0, 1])
  expect(lastError.value).toBeNull()
})

it('scales a formula from its corner but keeps the font on side resize and leaves height automatic', async () => {
  const s = fixture('<StudioFormula v-drag="[10,20,200,NaN]" :font-size="24" latex="x^2" />')
  const box = { x: 30, y: 30, w: 200, h: 40 }
  const { gizmo } = gizmoFor(s, () => box)
  gizmo.startResize(mouse('pointerdown', 230, 70), 'se')
  window.dispatchEvent(mouse('pointermove', 330, 90))
  expect(selection.value?.el.style.fontSize).toBe('36px')
  window.dispatchEvent(mouse('pointerup', 330, 90))
  await vi.waitFor(() => expect(selection.value?.sourceSnapshot).toBe(s.source.value))
  expect(s.source.value).toContain('v-drag="[10,20,300,NaN]" :font-size="36"')
  Object.assign(box, { w: 300, h: 60 })
  gizmo.startResize(mouse('pointerdown', 330, 60), 'e')
  window.dispatchEvent(mouse('pointermove', 370, 60))
  window.dispatchEvent(mouse('pointerup', 370, 60))
  await vi.waitFor(() => expect(selection.value?.sourceSnapshot).toBe(s.source.value))
  expect(s.source.value).toContain('v-drag="[10,20,340,NaN]" :font-size="36"')
})
