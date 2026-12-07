import { effectScope, nextTick, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { tagSignature } from '../shared/signature'
import { readDrag } from '../client/md/drag'
import { readTable } from '../client/md/table'

vi.mock('@slidev/client/logic/contextMenu.ts', () => ({ openContextMenu: () => {} }))
// Only the slide host is substituted; selection, source lookup and gestures are real.
const host = vi.hoisted(() => ({ elements: [] as any[] }))
vi.mock('../client/dom', () => ({
  belongsToSlide: (el: unknown) => host.elements.includes(el),
  mappedElements: () => host.elements,
  slideElement: () => ({}),
  elementRoot: (el: unknown) => el,
}))

import { useSelection } from '../client/composables/useSelection'
import { useTransformGizmo } from '../client/composables/useTransformGizmo'
import { busy, editing, selection, selectedTargets, snapEnabled, studioOpen, tableCell, tableRange } from '../client/state'

class SlideElement extends EventTarget {
  tagName: string
  style: Record<string, string> = {}
  dataset: Record<string, string>
  constructor(line: number, source: string) {
    super()
    const tag = source.match(/^<(\w+)/)![1]
    this.tagName = tag.toUpperCase()
    const pos = readDrag(source, [0, 1])?.pos
    if (pos?.rotate) this.style.transform = `rotate(${pos.rotate}deg)`
    this.dataset = { studioSrc: `${line},${line + 1}`, studioKind: 'html', studioTag: tag, studioSig: tagSignature(source.slice(0, source.indexOf('>') + 1)) }
  }
  closest(selector: string) { return selector.includes('[data-studio-src]') ? this : null }
  contains(el: unknown) { return el === this }
  getBoundingClientRect() {
    const left = this.dataset.studioSrc?.startsWith('0,') ? 10 : 200
    return { left, top: 20, width: 100, height: 80, right: left + 100, bottom: 100 }
  }
  getAttribute() { return JSON.stringify(this.style) }
  setAttribute(_name: string, value: string) { this.style = JSON.parse(value || '{}') }
}

const a = '<img v-drag="[10,20,100,80]" src="/a.png" />'
const b = '<img v-drag="[10,20,100,80]" src="/b.png" />'
let scope = effectScope()
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  selection.value = null
  editing.value = false
  busy.value = false
  studioOpen.value = false
  snapEnabled.value = true
})

function setup(firstSource = a, remove?: (next: string) => void) {
  const source = ref(`${firstSource}\n\n${b}`)
  const first = new SlideElement(0, firstSource)
  const second = new SlideElement(2, b)
  host.elements = [first, second]
  const document = Object.assign(new EventTarget(), {
    activeElement: null,
    contains: (el: unknown) => host.elements.includes(el),
    elementsFromPoint: () => [selection.value?.el],
    body: {},
  })
  const window = new EventTarget()
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', window)
  vi.stubGlobal('Element', SlideElement)
  vi.stubGlobal('HTMLElement', SlideElement)
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('getComputedStyle', () => ({ pointerEvents: 'auto', visibility: 'visible', opacity: '1' }))
  studioOpen.value = true
  snapEnabled.value = false
  scope = effectScope()
  let writes = 0
  let gizmo: ReturnType<typeof useTransformGizmo>
  const select = scope.run(() => useSelection(() => 1, () => source.value, remove && (async next => { remove(next); source.value = next }), event => gizmo.startMove(event)))!
  gizmo = scope.run(() => useTransformGizmo({
    canvas: {
      scale: ref(1), slideWidth: ref(960), slideHeight: ref(540),
      rect: ref({ left: 0, top: 0, width: 960, height: 540 }),
      boxOf: () => ({ x: 10, y: 20, w: 100, h: 80 }), originOf: () => ({ x: 0, y: 0 }),
    } as any,
    getTarget: () => selection.value, getTargets: () => selectedTargets.value, getContent: () => source.value, getNo: () => 1,
    baseline: () => ({ no: 1, base: { filepath: 'slides.md', index: 0, raw: source.value } }),
    commit: async (next, _label, options) => {
      const token = select.beginWrite(next)
      source.value = next
      writes++
      // Slidev remounts the page after changing its Markdown.
      host.elements = host.elements.map(el => {
        const line = Number(el.dataset.studioSrc.split(',')[0])
        const replacement = new SlideElement(line, next.split('\n')[line])
        replacement.dataset.studioKind = el.dataset.studioKind
        return replacement
      })
      await select.finishWrite(token, options)
    },
    selectThrough: select.selectThrough,
    onDoubleClick: event => select.editOnPointer(event),
  }))!
  function pointer(type: string, el = first, x = 30, y = 40, shiftKey = false) {
    const event = new Event(type, { cancelable: true })
    Object.defineProperties(event, {
      target: { value: el }, button: { value: 0 },
      clientX: { value: x }, clientY: { value: y }, shiftKey: { value: shiftKey },
    })
    ;(type === 'pointerdown' ? document : window).dispatchEvent(event)
  }
  function key(key: string) {
    const event = new Event('keydown', { cancelable: true })
    Object.defineProperty(event, 'key', { value: key })
    document.dispatchEvent(event)
    return event
  }
  return { first, second, select, gizmo, pointer, key, content: () => source.value, writes: () => writes, setContent: (next: string) => { source.value = next } }
}

it('moves an unselected object on its first press and writes once on release', async () => {
  const s = setup()
  s.pointer('pointerdown')
  s.pointer('pointermove', s.first, 70, 60)
  expect(s.first.style.left).toBe('50px')
  expect(s.writes()).toBe(0)
  s.pointer('pointerup')
  await nextTick()
  expect(s.content()).toContain('v-drag="[50,40,100,80]"')
  expect(s.writes()).toBe(1)
})

it('selects on a light click without changing the source', () => {
  const s = setup()
  s.pointer('pointerdown')
  s.pointer('pointermove', s.first, 31, 41)
  s.pointer('pointerup')
  expect(selection.value?.el).toBe(s.first)
  expect(s.content()).toBe(`${a}\n\n${b}`)
  expect(s.writes()).toBe(0)
})

it('does not swallow a quick drag of another object near the previous click', () => {
  const s = setup()
  s.pointer('pointerdown')
  s.pointer('pointerup')
  s.pointer('pointerdown', s.second)
  s.pointer('pointermove', s.second, 70, 60)
  s.pointer('pointerup', s.second)
  expect(s.writes()).toBe(1)
  expect(s.second.style.left).toBe('50px')
  expect(s.content().split('\n')[0]).toBe(a)
})

it('allows consecutive drags after HMR instead of treating them as double clicks', async () => {
  const s = setup()
  for (let i = 0; i < 2; i++) {
    const el = host.elements[0]
    s.pointer('pointerdown', el)
    s.pointer('pointermove', el, 70 + i * 10, 60)
    s.pointer('pointerup', el)
    await vi.waitFor(() => expect(busy.value).toBe(false))
    expect(selection.value?.el).toBe(host.elements[0])
  }
  expect(s.writes()).toBe(2)
})

it('hands a second click on the same text object to inline editing without moving it', () => {
  const s = setup('<div data-studio-element="text" v-drag="[10,20,100,80]">Hello</div>')
  s.pointer('pointerdown')
  s.pointer('pointerup')
  s.pointer('pointerdown')
  expect(editing.value).toBe(true)
  expect(s.writes()).toBe(0)
})

it('leaves StudioTable double-clicks to the cell editor', () => {
  const s = setup('<StudioTable :rows="[[\'A\']]" />')
  s.pointer('pointerdown')
  s.pointer('pointerup')
  s.pointer('pointerdown')
  expect(selection.value?.tag).toBe('StudioTable')
  expect(editing.value).toBe(false)
})

it.each(['other object', 'blank'] as const)('does not let an older reselect overwrite a later choice: %s', async (choice) => {
  const s = setup()
  s.select.select(s.first)
  const original = selection.value!
  const pending = s.select.finishWrite(s.select.beginWrite())
  if (choice === 'blank') selection.value = null
  else s.select.select(s.second)
  const chosen = selection.value
  await pending
  expect(selection.value).toBe(chosen)
})

it('keeps the same object after a preceding edit shifts its source lines', async () => {
  const s = setup()
  s.select.select(s.second)
  const token = s.select.beginWrite()
  s.setContent(`intro\n\n${a}\n\n${b}`)
  host.elements = [new SlideElement(2, a), new SlideElement(4, b)]
  await s.select.finishWrite(token)
  expect(selection.value?.el).toBe(host.elements[1])
  expect(selection.value?.range).toEqual([4, 5])
})

it.each(['reselect', 'selectInserted'] as const)('stops %s waiting for rendering when the user selects another object', async (method) => {
  vi.useFakeTimers()
  const s = setup()
  s.select.select(s.first)
  const original = selection.value!
  host.elements = []
  const pending = method === 'reselect'
    ? s.select.finishWrite(s.select.beginWrite())
    : s.select.selectInserted(original.tag, original.range!)
  await nextTick()
  host.elements = [s.first, s.second]
  s.select.select(s.second)
  const chosen = selection.value
  await vi.advanceTimersByTimeAsync(40)
  await pending
  expect(selection.value).toBe(chosen)
})

it('restores a shape rotation when Escape cancels the gesture', () => {
  const s = setup('<StudioShape kind="rect" v-drag="[10,20,100,80,30]" />')
  s.select.select(s.first)
  const press = new Event('pointerdown', { cancelable: true })
  Object.defineProperties(press, { button: { value: 0 }, clientX: { value: 60 }, clientY: { value: 0 } })
  s.gizmo.startRotate(press as PointerEvent)
  s.pointer('pointermove', s.first, 160, 60)
  expect(s.first.style.transform).toBe('rotate(90deg)')
  const escape = new Event('keydown', { cancelable: true })
  Object.defineProperty(escape, 'key', { value: 'Escape' })
  window.dispatchEvent(escape)
  expect(s.first.style.transform).toBe('rotate(30deg)')
  expect(s.writes()).toBe(0)
})

it('Shift-selects independent text objects and moves the selection with one write', async () => {
  const text = '<div data-studio-element="text" v-drag="[10,20,100,NaN]">Hello</div>'
  const s = setup(text)
  // A separately positioned component is eligible alongside Studio basic objects.
  s.second.dataset.studioKind = 'component'
  s.pointer('pointerdown')
  s.pointer('pointerup')
  s.pointer('pointerdown', s.second, 30, 40, true)
  expect(selectedTargets.value.map(target => target.el)).toEqual([s.first, s.second])
  s.pointer('pointerdown', s.first)
  s.pointer('pointermove', s.first, 70, 60)
  expect(s.first.style.left).toBe('50px')
  expect(s.second.style.left).toBe('50px')
  expect(s.writes()).toBe(0)
  s.pointer('pointerup')
  await nextTick()
  expect(s.content()).toContain('v-drag="[50,40,100,NaN]"')
  expect(s.content()).toContain('v-drag="[50,40,100,80]"')
  expect(s.writes()).toBe(1)
  await vi.waitFor(() => expect(busy.value).toBe(false))
  s.select.select(host.elements[0])
  expect(selectedTargets.value).toHaveLength(1)
})

it('box-selects independent objects from slide space and clears the marquee on release', () => {
  const s = setup('<div data-studio-element="text" v-drag="[10,20,100,NaN]">Hello</div>')
  s.second.dataset.studioKind = 'component'
  const blank = new SlideElement(4, '<div />')
  blank.closest = () => null
  host.elements.push(blank)
  s.pointer('pointerdown', blank, 0, 0)
  s.pointer('pointermove', blank, 150, 150)
  expect(selectedTargets.value.map(target => target.el)).toEqual([s.first])
  s.pointer('pointermove', blank, 350, 150)
  expect(selectedTargets.value.map(target => target.el)).toEqual([s.first, s.second])
  s.pointer('pointerup', blank)
  expect(s.writes()).toBe(0)
})

it('clears selected table cells with one write and lets Escape return to object commands', async () => {
  const write = vi.fn()
  const s = setup(`<StudioTable :columns="[{ label: 'Title' }, { label: 'Keep' }]" :rows="[['value', 'other']]" class="custom" />`, write)
  s.select.select(s.first)
  const original = selection.value
  tableCell.value = { row: null, column: 0 }
  tableRange.value = { rowStart: -1, rowEnd: 0, columnStart: 0, columnEnd: 0 }

  expect(s.key('Delete').defaultPrevented).toBe(true)
  expect(write).toHaveBeenCalledOnce()
  expect(selection.value).toBe(original)
  expect(s.content()).toContain('class="custom"')
  expect(s.content()).toContain(b)
  const end = s.content().split('\n\n')[0]!.split('\n').length
  const { table } = readTable(s.content(), [0, end])
  expect(table.columns.map(column => column.label)).toEqual(['', 'Keep'])
  expect(table.rows).toEqual([['', 'other']])

  host.elements = [new SlideElement(0, s.content().split('\n\n')[0]!), s.second]
  await nextTick()
  await nextTick()
  expect(s.key('Escape').defaultPrevented).toBe(true)
  expect(selection.value?.range).toEqual([0, end])
  expect(tableCell.value).toBeNull()
  expect(tableRange.value).toBeNull()
  expect(s.key('Backspace').defaultPrevented).toBe(true)
  await vi.waitFor(() => expect(selection.value).toBeNull())
})

it('clears an external stale duplicate selection before Delete can write the other copy', () => {
  const write = vi.fn()
  const s = setup(b, write)
  s.select.select(s.first)
  expect(selection.value?.range).toEqual([0, 1])
  s.setContent(b)
  expect(selection.value).toBeNull()
  s.select.select(s.first)
  expect(selection.value?.range).toBeNull() // old DOM, not a fresh duplicate click
  s.select.select(s.second)
  expect(selection.value?.range).toBeNull() // sibling is stale as well
  s.key('Delete')
  expect(write).not.toHaveBeenCalled()
  expect(s.content()).toBe(b)
})

it('keeps explicit fresh duplicate clicks distinct', () => {
  const s = setup(b)
  s.select.select(s.second)
  expect(selection.value?.range).toEqual([2, 3])
})

it('rebinds a known edit whose opening-tag signature changed', async () => {
  const s = setup()
  s.select.select(s.first)
  const token = s.select.beginWrite()
  const edited = a.replace('/a.png', '/new.png')
  s.setContent(`${edited}\n\n${b}`)
  host.elements = [new SlideElement(0, edited), s.second]
  await s.select.finishWrite(token)
  expect(selection.value?.el).toBe(host.elements[0])
  expect(selection.value?.sourceSnapshot).toBe(s.content())
})
