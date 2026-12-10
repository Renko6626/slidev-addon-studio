import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import type { SlideInfo } from '@slidev/types'
import type { CatalogComponent, StudioTarget } from '../client/types'
import { expect, it } from 'vitest'
import { pageSourceInfo, pageSource, projectScripts } from '../client/source-context'

const require = createRequire(import.meta.url)
const cliRequire = createRequire(require.resolve('@slidev/cli/package.json'))
const { parseSync } = await import(pathToFileURL(cliRequire.resolve('@slidev/parser')).href) as {
  parseSync: (raw: string, filepath: string) => { slides: NonNullable<SlideInfo['source']>[] }
}

it('locates an imported page in its own file and retains its original Markdown and notes', () => {
  const markdown = '# Before\n\n---\nlayout: none\n---\n\n# Imported\n\n<GuestCard title="Guest" />\n\n<!-- speaker notes -->\n'
  const root = resolve('project')
  const file = join(root, 'pages', 'intro.md')
  const component = join(root, 'components', 'GuestCard.vue')
  const source = parseSync(markdown, file).slides[1]
  const slide = { source, content: source.content } as SlideInfo
  expect(pageSource(slide)).toEqual({ file, line: 3, markdown: source.raw })
  expect(pageSource(slide).markdown).toContain('<!-- speaker notes -->')
  const target = { no: 3, sourceSnapshot: source.contentRaw, range: [2, 3], kind: 'component', tag: 'GuestCard', label: 'GuestCard' } as StudioTarget
  const context = pageSourceInfo({
    no: 3, slide, project: { name: 'Deck', root, entry: 'slides.md', files: [] },
    previewUrl: 'http://localhost:3031/3?studio=0',
    selections: [{ target, component: { name: 'GuestCard', file: component, source: 'project', props: [{ name: 'title', type: 'string', control: 'text' }], propsMode: 'declared' } as CatalogComponent, field: 'title' }],
    error: 'GuestCard.vue:12: Unexpected token',
  })
  expect(context).toContain(`工程目录：${root}`)
  expect(context).toContain(`入口文件：slides.md\n当前页：第 3 页\n当前页源码：${file}:3`)
  expect(context).toContain('播放预览地址：http://localhost:3031/3?studio=0')
  expect(context).toContain(`所属源码块：${file}:9`)
  expect(context).toContain(`组件定义：${component}\n组件来源：project\n组件字段：title`)
  expect(context).toContain('编辑能力：fields')
  expect(context).toContain('选中对象的页面源码：\n<GuestCard title="Guest" />')
  expect(context).toContain('最近错误：\nGuestCard.vue:12: Unexpected token')
  expect(context).toContain(`当前页原始 Markdown：\n${source.raw}`)
})

it('includes all selected blocks, but never attributes a stale selection to new source', () => {
  const file = resolve('project', 'slides.md')
  const source = parseSync('# Title\n\n<div>\nContent\n</div>\n', file).slides[0]
  const slide = { source } as SlideInfo
  const heading = { no: 1, range: [0, 1], sourceSnapshot: source.contentRaw, kind: 'heading', label: 'Title' } as StudioTarget
  const block = { ...heading, range: [2, 5], kind: 'html', label: 'Box' } as StudioTarget
  const selections = [heading, block].map(target => ({ target, component: null, field: null }))
  const input = { no: 1, slide, project: null, selections }
  const context = pageSourceInfo(input)
  expect(context).toContain('选区：2 个对象')
  expect(context).toContain(`所属源码块：${file}:3-5`)
  expect(context).toContain('选中对象的页面源码：\n<div>\nContent\n</div>')
  const stale = pageSourceInfo({ ...input, selections: [...selections, { ...selections[0], target: { ...heading, sourceSnapshot: '# Before' } }] })
  expect(stale).toContain('选区：已失效，需重新选中')
  expect(stale).not.toContain('选中对象的页面源码：')
  const unmapped = pageSourceInfo({ ...input, selections: [{ target: { ...heading, range: [99, 100] }, component: null, field: null }] })
  expect(unmapped).toContain('未定位独立源码块')
  expect(unmapped).not.toContain('选中对象的页面源码：')
})

it('lists project script paths without inferring page dependencies or guessing missing locations', () => {
  expect(projectScripts([
    { name: 'stores', path: 'stores', kind: 'directory', children: [{ name: 'game.ts', path: 'stores/game.ts', kind: 'file' }] },
    { name: 'notes.md', path: 'notes.md', kind: 'file' },
    { name: 'external.ts', path: 'external.ts', kind: 'link' },
  ])).toEqual(['stores/game.ts'])
  expect(pageSource(null)).toEqual({ file: '', line: null, markdown: '' })
})


it('includes existing guide and skill paths independently and omits absent paths', () => {
  const root = resolve('project')
  const project = { name: 'Deck', root, entry: 'slides.md', files: [] }
  const input = { no: 1, slide: null, project }
  const agentsGuide = join(root, 'AGENTS.md')
  const studioSkill = join(root, 'node_modules', 'slidev-addon-studio', 'skills', 'studio-authoring', 'SKILL.md')
  for (const guides of [{}, { agentsGuide }, { studioSkill }, { agentsGuide, studioSkill }]) {
    const reference = pageSourceInfo({ ...input, project: { ...project, ...guides } })
    if (guides.agentsGuide) expect(reference).toContain(`工程约定：${agentsGuide}`)
    else expect(reference).not.toContain('工程约定：')
    if (guides.studioSkill) expect(reference).toContain(`Studio 技能：${studioSkill}`)
    else expect(reference).not.toContain('Studio 技能：')
  }
})
