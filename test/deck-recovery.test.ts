import type { ResolvedSlidevOptions, SlidevData } from '@slidev/types'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { applyDeckAction } from '../node/deck'
import { applyDeckRecovery, deckRecoveryState } from '../node/deck-recovery'

const require = createRequire(import.meta.url)
const cliRequire = createRequire(require.resolve('@slidev/cli/package.json'))
const parser = await import(pathToFileURL(cliRequire.resolve('@slidev/parser/fs')).href)
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function project(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-recovery-'))
  dirs.push(dir)
  const path = (name: string) => join(dir, name)
  const read = (name: string) => readFileSync(path(name), 'utf8')
  const write = (name: string, raw: string) => writeFileSync(path(name), raw)
  Object.entries(files).forEach(([name, raw]) => write(name, raw))
  const roots = { userRoot: dir, roots: [dir], allowedRoots: [dir], userWorkspaceRoot: dir }
  const data: SlidevData = await parser.load(roots, path('slides.md'))
  const options = { ...roots, data, mode: 'dev' } as unknown as ResolvedSlidevOptions
  const reload = async () => { Object.assign(data, await parser.load(roots, path('slides.md'))) }
  const base = (no: number) => {
    const s = data.slides[no - 1].source
    return { filepath: s.filepath, index: s.index, revision: s.revision, start: s.start }
  }
  const remove = async (no: number) => applyDeckAction(options, { action: 'remove', no, base: base(no) })
  return { options, path, read, write, reload, remove }
}

it('restores the exact CRLF imported file and original presentation location after reload', async () => {
  const entry = '# Entry\n\n---\nsrc: ./chapter.md\n---\n'
  const chapter = '# A\r\n\r\n---\r\nlayout: center # preserve\r\n---\r\n\r\n# B\r\n\r\n<!--\r\nNote\r\n-->\r\n\r\n---\r\n\r\n# C\r\n'
  const p = await project({ 'slides.md': entry, 'chapter.md': chapter })
  await p.remove(3)
  const { deleted } = deckRecoveryState(p.options)
  expect(deleted).toMatchObject({ filepath: p.path('chapter.md'), index: 1, title: 'B' })
  expect(p.read('chapter.md')).not.toContain('# B')
  await p.reload()
  expect(deckRecoveryState(p.options).deleted).toEqual(deleted)
  const restored = await applyDeckRecovery(p.options, { action: 'restore', base: deleted! })
  expect(restored).toMatchObject({ source: { filepath: p.path('chapter.md'), index: 1 } })
  expect(p.read('chapter.md')).toBe(chapter)
  expect(p.read('slides.md')).toBe(entry)
  expect(deckRecoveryState(p.options).deleted).toBe(null)
  await expect(applyDeckRecovery(p.options, { action: 'restore', base: deleted! })).rejects.toMatchObject({ code: 'sourceConflict' })
})

it('does not restore a deletion over subsequent external edits, even after HMR', async () => {
  const p = await project({ 'slides.md': '# A\n\n---\n\n# B\n\n---\n\n# C\n' })
  await p.remove(2)
  await p.reload()
  const { deleted } = deckRecoveryState(p.options)
  const external = p.read('slides.md').replace('# C', '# Agent changed C')
  p.write('slides.md', external)
  await p.reload()
  await expect(applyDeckRecovery(p.options, { action: 'restore', base: deleted! })).rejects.toMatchObject({ code: 'sourceConflict' })
  expect(p.read('slides.md')).toBe(external)
  expect(deckRecoveryState(p.options).deleted).toEqual(deleted)
})

it('lists and unhides both frontmatter styles in imported files without modifying note or other source', async () => {
  const entry = '# Entry\n\n---\nsrc: ./chapter.md\n---\n'
  const chapter = '# Visible\r\n\r\n---\r\nhide: true # author comment\r\ndisabled: true\r\nlayout: center\r\n---\r\n\r\n# Hidden\r\n\r\n<!--\r\nNote\r\n-->\r\n\r\n---\r\n\r\n```yaml\r\ndisabled: true\r\n```\r\n\r\n# Fenced\r\n'
  const p = await project({ 'slides.md': entry, 'chapter.md': chapter })
  const { hidden } = deckRecoveryState(p.options)
  expect(hidden.map(page => [page.title, page.flags])).toEqual([
    ['Hidden', ['hide', 'disabled']], ['Fenced', ['disabled']],
  ])
  const result = await applyDeckRecovery(p.options, { action: 'unhide', base: hidden[0] })
  expect(result).toMatchObject({ source: { index: 1 } })
  expect(p.read('chapter.md')).toContain('hide: false # author comment\r\ndisabled: false')
  expect(p.read('chapter.md')).toContain('<!--\r\nNote\r\n-->')
  expect(p.read('chapter.md')).not.toMatch(/(?<!\r)\n/)
  await p.reload()
  const fenced = deckRecoveryState(p.options).hidden[0]
  expect(fenced.title).toBe('Fenced')
  const opened = await applyDeckRecovery(p.options, { action: 'unhide', base: fenced })
  expect(opened).toMatchObject({ source: { index: 2 } })
  expect(p.read('chapter.md')).toContain('```yaml\r\ndisabled: false\r\n```')
  await p.reload()
  expect(deckRecoveryState(p.options).hidden).toEqual([])
  expect(p.read('slides.md')).toBe(entry)
})

it('unhides a src directive without waiting for a nonexistent directive page', async () => {
  const p = await project({
    'slides.md': '# Entry\n\n---\nhide: true\nsrc: ./chapter.md#2\n---\n',
    'chapter.md': '# One\n\n---\n\n# Two\n',
  })
  const hidden = deckRecoveryState(p.options).hidden[0]
  const opened = await applyDeckRecovery(p.options, { action: 'unhide', base: hidden })
  expect(opened.source).toBe(null)
  await p.reload()
  expect(p.options.data.slides[1].source.filepath).toBe(p.path('chapter.md'))
  expect(p.options.data.slides[1].source.index).toBe(1)
})

it('recovers hidden pages outside an active src range without a navigation target and rejects stale hidden data', async () => {
  const p = await project({
    'slides.md': '# Entry\n\n---\nsrc: ./chapter.md#1\n---\n',
    'chapter.md': '# Visible\n\n---\nhide: true\n---\n\n# Hidden\n',
  })
  const stale = deckRecoveryState(p.options).hidden[0]
  const external = p.read('chapter.md').replace('# Hidden', '# New hidden title')
  p.write('chapter.md', external)
  await p.reload()
  await expect(applyDeckRecovery(p.options, { action: 'unhide', base: stale })).rejects.toMatchObject({ code: 'sourceConflict' })
  expect(p.read('chapter.md')).toBe(external)
  const opened = await applyDeckRecovery(p.options, { action: 'unhide', base: deckRecoveryState(p.options).hidden[0] })
  expect(opened.source).toBe(null)
  expect(opened.state.hidden).toEqual([])
  await p.reload()
  expect(p.options.data.slides).toHaveLength(2)
})
