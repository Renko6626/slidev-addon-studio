import type { SlideInfo, SlidePatch } from '@slidev/types'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, ref, unref, type MaybeRef } from 'vue'
import { parse, parseDocument } from 'yaml'
import { useSlideSource, useStudioHistory } from '../client/composables/useSlideSource'
import { action } from '../client/i18n'
import { busy, clearSelection, selection, staleSelection } from '../client/state'
import type { StudioTarget } from '../client/types'

const { pages } = vi.hoisted(() => ({ pages: new Map<number, any>() }))
vi.mock('@slidev/client/composables/useSlideInfo.ts', () => ({
  useDynamicSlideInfo(no: MaybeRef<number>) {
    return { info: computed({ get: () => pages.get(unref(no)).value, set: value => { pages.get(unref(no)).value = value } }) }
  },
}))

function slide(no: number, content: string, frontmatterRaw = '', note = ''): SlideInfo {
  const fields = { content, frontmatterRaw, frontmatter: parse(frontmatterRaw) ?? {}, note, revision: content }
  return { ...fields, index: no - 1, source: { ...fields, filepath: '/slides.md', index: no - 1, start: 0, contentStart: 0, end: 0, contentRaw: content, raw: JSON.stringify([frontmatterRaw, content, note]) } }
}

function replace(no: number, value: SlideInfo) { pages.get(no).value = value }
function get(no: number): SlideInfo { return pages.get(no).value }

const label = action('actionSet', { name: 'test' })
const history = useStudioHistory()
let request: ReturnType<typeof vi.fn>
beforeEach(() => {
  pages.set(1, ref(slide(1, 'First', 'layout: default\nsettings:\n  old: true\n')))
  pages.set(2, ref(slide(2, 'Second')))
  history.reset()
  busy.value = false
  request = vi.fn(async (_url: string, init: RequestInit) => {
    const { no, base, patch } = JSON.parse(String(init.body)) as { no: number, base: SlideInfo['source'], patch: SlidePatch }
    const current = get(no)
    expect(base).toEqual({ filepath: current.source.filepath, index: current.source.index, raw: current.source.raw })
    const doc = parseDocument(patch.frontmatterRaw ?? current.source.frontmatterRaw ?? '')
    for (const [key, value] of Object.entries(patch.frontmatter ?? {})) doc.set(key, value)
    const raw = doc.toString() === 'null\n' ? '' : doc.toString()
    return Response.json(slide(no, patch.content ?? current.content, raw, patch.note ?? current.note))
  })
  vi.stubGlobal('fetch', request)
})
afterEach(() => {
  vi.unstubAllGlobals()
  pages.clear()
  clearSelection()
})

it('locks the request page before a delayed frontmatter write and groups mixed edits into one request', async () => {
  const page = ref(1)
  const source = useSlideSource(page)
  const initial = source.baseline()
  const write = source.setFrontmatter({ layout: 'center', settings: { new: true } }, label)
  expect(busy.value).toBe(true)
  page.value = 2
  await write
  expect(request).toHaveBeenCalledTimes(1)
  expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ ...initial, patch: { frontmatterRaw: expect.stringContaining('layout: center'), frontmatter: { settings: { new: true } } } })
  expect(get(1).source.frontmatter).toEqual({ layout: 'center', settings: { new: true } })
  expect(source.content.value).toBe('Second')

  await history.undo()
  expect(get(1).source.frontmatter).toEqual({ layout: 'default', settings: { old: true } })
  await history.redo()
  expect(get(1).source.frontmatter).toEqual({ layout: 'center', settings: { new: true } })
})

it('leaves history intact on failed writes, undo and redo and permits retry', async () => {
  const source = useSlideSource(1)
  function fail() { request.mockResolvedValueOnce(Response.json({ error: 'disk failed' }, { status: 500 })) }
  fail()
  await expect(source.setContent('Changed', label)).rejects.toThrow('disk failed')
  expect(history.canUndo.value).toBe(false)
  await source.setContent('Changed', label)
  expect(history.canUndo.value).toBe(true)
  fail()
  await expect(history.undo()).rejects.toThrow('disk failed')
  expect(history.canUndo.value).toBe(true)
  expect(history.canRedo.value).toBe(false)
  await history.undo()
  expect(source.content.value).toBe('First')
  fail()
  await expect(history.redo()).rejects.toThrow('disk failed')
  expect(history.canRedo.value).toBe(true)
  expect(history.canUndo.value).toBe(false)
  await history.redo()
  expect(source.content.value).toBe('Changed')
})

it('rejects stale draft and history snapshots even if another page is now selected', async () => {
  const page = ref(1)
  const source = useSlideSource(page)
  const draft = source.baseline()
  page.value = 2
  await expect(source.setContent('Draft', label, { baseline: draft })).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  page.value = 1
  await source.setContent('Changed', label)
  replace(1, slide(1, 'Externally changed'))
  await expect(history.undo()).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
  expect(history.canUndo.value).toBe(true)
})

it('does not install a late write response over a newer cache and rejects overlapping writes', async () => {
  const source = useSlideSource(1)
  let resolve!: (response: Response) => void
  request.mockImplementationOnce(() => new Promise(r => { resolve = r }))
  const write = source.setContent('Changed', label)
  await Promise.resolve()
  await expect(source.setContent('Overlapping', label)).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
  replace(1, slide(1, 'External'))
  resolve(Response.json(slide(1, 'Changed')))
  await expect(write).rejects.toThrow()
  expect(history.canUndo.value).toBe(false)
  expect(source.content.value).toBe('External')
  expect(busy.value).toBe(false)
})

it('supports sequential content undo and redo with a canonical server baseline', async () => {
  const source = useSlideSource(1)
  await source.setContent('One', label)
  await source.setContent('Two', label)
  await source.setNote('Presenter notes')
  await history.undo()
  expect(source.note.value).toBe('')
  await history.undo()
  expect(source.content.value).toBe('One')
  await history.undo()
  expect(source.content.value).toBe('First')
  await history.redo()
  expect(source.content.value).toBe('One')
  await history.redo()
  expect(source.content.value).toBe('Two')
  await history.redo()
  expect(source.note.value).toBe('Presenter notes')
})

it('edits the authored Markdown without saving generated preparser output', async () => {
  const current = get(1)
  current.content = current.source.content = '# Generated heading'
  const source = useSlideSource(1)
  expect(source.content.value).toBe('First')
  await source.setContent(source.content.value + ' edit', label)
  expect(source.content.value).toBe('First edit')
})

it('clears a rejected selection immediately even if the file watcher has not refreshed the page', async () => {
  const source = useSlideSource(1)
  selection.value = { no: 1 } as StudioTarget
  request.mockResolvedValueOnce(Response.json({ error: 'Source changed', code: 'sourceConflict' }, { status: 409 }))
  await expect(source.setContent('Edit', label)).rejects.toThrow()
  expect(selection.value).toBeNull()
  expect(staleSelection.value).toBe(true)
  expect(history.canUndo.value).toBe(false)
})
