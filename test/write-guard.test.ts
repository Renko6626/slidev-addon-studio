import type { ResolvedSlidevOptions, SlidevMarkdown } from '@slidev/types'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { applyDeckAction } from '../node/deck'
import { checkedFiles, writeChecked } from '../node/write-guard'
import { applySlideWrite } from '../node/slide-write'

const require = createRequire(import.meta.url)
const cliRequire = createRequire(require.resolve('@slidev/cli/package.json'))
const { parseSync } = await import(pathToFileURL(cliRequire.resolve('@slidev/parser')).href)
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true })
})

const fixture = '# First\n\n---\nlayout: center # keep\n---\n\n## Middle\n\n<!--\nNote\n-->\n\n---\n\n# Last\n'
function deck(raw = fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-write-'))
  dirs.push(dir)
  const filepath = join(dir, 'slides.md')
  writeFileSync(filepath, raw)
  const entry: SlidevMarkdown = parseSync(raw, filepath)
  const options = { data: {
    entry,
    markdownFiles: { [filepath]: entry },
    slides: entry.slides.map((source, index) => ({ ...source, source, index })),
  } } as unknown as ResolvedSlidevOptions
  const read = () => readFileSync(filepath, 'utf8')
  const base = (no: number) => options.data.slides[no - 1].source
  const structuralBase = (no: number) => {
    const { filepath, index, revision, start } = base(no)
    return { filepath, index, revision, start }
  }
  const write = (raw: string) => writeFileSync(filepath, raw)
  return { options, read, base, structuralBase, write }
}

it('patches empty body and notes, preserving CRLF and neighboring slide bytes', async () => {
  const d = deck(fixture.replace(/\n/g, '\r\n'))
  const first = d.base(1).raw
  const last = d.base(3).raw
  const saved = await applySlideWrite(d.options, { no: 2, base: d.base(2), patch: { content: '', note: 'Revised' } })
  expect(saved.content).toBe('')
  expect(saved.source.content).toBe('')
  expect(saved.note).toBe('Revised')
  expect(saved.frontmatterRaw).toContain('layout: center # keep')
  expect(d.read()).not.toMatch(/(?<!\r)\n/)
  expect(d.read()).toContain(first.replace(/\n/g, '\r\n'))
  expect(d.read()).toContain(last.replace(/\n/g, '\r\n'))
  expect(saved.source.raw).toContain('Revised')
  // Sequential in-process write, before Slidev's watcher refreshes.
  const second = await applySlideWrite(d.options, { no: 2, base: saved.source, patch: { content: '# New' } })
  expect(second.content).toBe('# New')
  expect(second.note).toBe('Revised')
  expect(d.options.data.slides[1].source.raw).toBe(d.base(2).raw)
  await expect(applySlideWrite(d.options, { no: 2, base: saved.source, patch: { content: '# Stale' } })).rejects.toMatchObject({ code: 'sourceConflict' })
})

it('rejects shifted page mappings even when the referenced source is identical', async () => {
  const d = deck()
  const external = '# Inserted\n\n---\n\n' + fixture
  d.write(external)
  await expect(applySlideWrite(d.options, { no: 2, base: d.base(2), patch: { content: 'Stale' } })).rejects.toMatchObject({ code: 'sourceConflict' })
  await expect(applyDeckAction(d.options, { action: 'remove', no: 2, base: d.structuralBase(2) })).rejects.toMatchObject({ code: 'sourceConflict' })
  expect(d.read()).toBe(external)
})

it('checks the move target baseline, then preserves CRLF when reordering', async () => {
  const d = deck(fixture.replace(/\n/g, '\r\n'))
  await expect(applyDeckAction(d.options, { action: 'move', no: 2, to: 3, base: d.structuralBase(2), targetBase: d.structuralBase(2) })).rejects.toMatchObject({ code: 'sourceConflict' })
  await expect(applyDeckAction(d.options, { action: 'move', no: 2, to: 3, base: d.structuralBase(2), targetBase: d.structuralBase(3) })).resolves.toMatchObject({ no: 3 })
  expect(d.read()).not.toMatch(/(?<!\r)\n/)
  expect(d.read().indexOf('# Last')).toBeLessThan(d.read().indexOf('## Middle'))
  await expect(applyDeckAction(d.options, { action: 'move', no: 2, to: 3, base: d.structuralBase(2), targetBase: d.structuralBase(3) })).rejects.toMatchObject({ code: 'sourceConflict' })
})

it('clears a plain slide body without losing the slide and honors mixed frontmatter edits', async () => {
  const d = deck()
  const middle = await applySlideWrite(d.options, { no: 3, base: d.base(3), patch: { content: '' } })
  expect(middle.content).toBe('')
  const next = await applySlideWrite(d.options, { no: 3, base: middle.source, patch: { frontmatterRaw: 'layout: center # keep', frontmatter: { options: { value: 2 } } } })
  expect(next.frontmatter).toMatchObject({ layout: 'center', options: { value: 2 } })
  expect(next.frontmatterRaw).toContain('# keep')
})

it('keeps an external edit made after the read and removes the staged replacement', () => {
  const d = deck()
  const checked = checkedFiles(d.options)
  const path = d.base(1).filepath
  d.write('# External edit')
  expect(() => writeChecked(d.options, path, fixture, '# My edit', checked, true))
    .toThrow(/source changed/i)
  expect(d.read()).toBe('# External edit')
  expect(readdirSync(dirname(path))).toEqual(['slides.md'])
})
