import type { SlideInfo } from '@slidev/types'
import type { CatalogComponent, StudioTarget } from '../client/types'
import { expect, it } from 'vitest'
import { selectionCapability } from '../client/selection-capability'
import { selectionSource } from '../client/source-context'

const markup = '<Card title="Hello" :image="computedUrl" v-drag="[1,2,300,150]" />'
const card = { name: 'Card', propsMode: 'declared', props: [
  { name: 'title', control: 'text' }, { name: 'image', control: 'image' },
] } as CatalogComponent
const target = { tag: 'Card', range: [0, 1], sourceSnapshot: markup } as StudioTarget

it('distinguishes moving the whole card from editing a literal field or handing off a binding', () => {
  expect(selectionCapability(target, markup, card, null, false)).toBe('canvas')
  expect(selectionCapability(target, markup, card, 'title', false)).toBe('fields')
  expect(selectionCapability(target, markup, card, 'image', false)).toBe('source')
  const dynamic = markup.replace('[1,2,300,150]', 'position')
  expect(selectionCapability({ ...target, sourceSnapshot: dynamic }, dynamic, card, null, false)).toBe('fields')
})

it('never advertises geometry for a shared/unmapped range or turns a stale click into a field edit', () => {
  expect(selectionCapability({ ...target, nested: true }, markup, card, null, false)).toBe('source')
  expect(selectionCapability({ ...target, range: null }, markup, card, 'title', false)).toBe('source')
  expect(selectionCapability({ ...target, range: null, prop: 'title' }, markup, null, null, false)).toBe('layoutField')
  expect(selectionCapability(target, '# External edit', card, 'title', false)).toBe('stale')
  expect(selectionCapability(null, markup, null, null, true)).toBe('stale')
})

it('shows the real one-based object line in an imported page, or explicitly the page start', () => {
  const slide = { source: { filepath: '/project/parts/intro.md', start: 10, contentStart: 13,
    raw: '---\ntitle: Intro\n---\n\n# Intro\n\n<Card />\n\n<!-- Note -->', contentRaw: '# Intro\n\n<Card />' } } as SlideInfo
  expect(selectionSource(slide, [2, 3])).toEqual({ file: '/project/parts/intro.md', line: 17, exact: true })
  expect(selectionSource(slide, null)).toEqual({ file: '/project/parts/intro.md', line: 11, exact: false })
})
