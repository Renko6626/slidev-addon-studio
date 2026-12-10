import type { SlideInfo } from '@slidev/types'
import type { ComponentEntry } from '../shared/catalog'
import type { ProjectFile, ProjectInfo } from '../shared/project'
import type { StudioTarget } from './types'
import { getBlock } from './md/lines'
import { selectionCapability } from './selection-capability'

export function pageSource(slide: SlideInfo | null) {
  const source = slide?.source
  return {
    file: source?.filepath ?? '',
    line: source && Number.isInteger(source.start) && source.start >= 0 ? source.start + 1 : null,
    markdown: source?.raw ?? '',
  }
}

/** Studio ranges start at the trimmed slide body, not at the page delimiter. */
export function selectionSource(slide: SlideInfo | null, range: [number, number] | null) {
  const page = pageSource(slide)
  const source = slide?.source
  const fallback = { file: page.file, line: page.line, exact: false }
  if (!source || !range || !source.contentRaw || page.line === null) return fallback
  const lines = source.raw.split(/\r?\n/)
  let start = source.contentStart - source.start
  if (source.frontmatterStyle === 'yaml') {
    const opening = lines.findIndex(line => /^\s*```ya?ml/.test(line))
    start = lines.findIndex((line, i) => i > opening && line.trim() === '```') + 1
  }
  while (start < lines.length && !lines[start].trim()) start++
  const body = source.contentRaw.split(/\r?\n/)
  if (!range.every(Number.isInteger) || range[0] < 0 || range[1] <= range[0] || range[1] > body.length
    || lines.slice(start, start + body.length).join('\n').trim() !== source.contentRaw.trim()) return fallback
  return { file: page.file, line: page.line + start + range[0], exact: true }
}

/** Project script inventory; no page dependency inference. */
export function projectScripts(files: ProjectFile[]): string[] {
  return files.flatMap(file => file.kind === 'directory' ? projectScripts(file.children ?? [])
    : file.kind === 'file' && /\.(?:ts|tsx|mts|cts)$/i.test(file.name) ? [file.path] : []).sort()
}

interface ReferenceSelection {
  target: StudioTarget
  component: ComponentEntry | null
  field: string | null
}

/** Human-readable reference to a snapshot, not a persistent object identifier. */
export function pageSourceInfo(input: {
  no: number
  slide: SlideInfo | null
  project: ProjectInfo | null
  previewUrl?: string
  selections?: ReferenceSelection[]
  staleSelection?: boolean
  missedSelection?: boolean
  error?: string | null
}) {
  const page = pageSource(input.slide)
  const location = page.file ? page.file + (page.line === null ? '' : `:${page.line}`) : '尚未取得源码位置'
  const content = input.slide?.source?.contentRaw ?? ''
  const selections = input.selections ?? []
  const stale = input.staleSelection || selections.some(({ target }) =>
    target.no !== input.no || target.staleSource || target.sourceSnapshot !== content)
  const objects = stale ? [] : selections.flatMap(({ target, component, field }, i) => {
    const source = selectionSource(input.slide, target.range)
    const range = source.exact ? target.range : null
    const access = range || target.prop ? selectionCapability(target, content, component, field, false) : 'source'
    return [
      '', `选中对象 ${i + 1}：${target.label}`,
      `对象类型：${target.element ?? target.kind}`,
      `编辑能力：${access}`,
      ...(range && source.line !== null ? [
        `所属源码块：${source.file}:${source.line}${range[1] - range[0] > 1 ? `-${source.line + range[1] - range[0] - 1}` : ''}`,
        ...(target.nested ? ['定位范围：共享源码块，不能独立定位'] : []),
      ] : [`所属源码：${location}（仅页起始位置，未定位独立源码块）`]),
      ...(target.prop ? [`布局字段：${target.prop}`] : []),
      ...(component ? [`组件名称：${component.name}`, `组件定义：${component.file}`, `组件来源：${component.source}`] : []),
      ...(field ? [`组件字段：${field}`] : []),
      ...(range ? ['选中对象的页面源码：', getBlock(content, range)] : []),
    ]
  })
  return [
    'Slidev Studio 页面引用',
    `工程目录：${input.project?.root ?? '尚未取得工程目录'}`,
    ...(input.project?.agentsGuide ? [`工程约定：${input.project.agentsGuide}`] : []),
    ...(input.project?.studioSkill ? [`Studio 技能：${input.project.studioSkill}`] : []),
    `入口文件：${input.project?.entry ?? '未知'}`,
    `当前页：第 ${input.no} 页`,
    `当前页源码：${location}`,
    ...(input.previewUrl ? [`播放预览地址：${input.previewUrl}`] : []),
    `选区：${stale ? '已失效，需重新选中' : selections.length ? `${selections.length} 个对象` : input.missedSelection ? '未能定位对象' : '整页'}`,
    ...objects,
    ...(input.error ? ['', '最近错误：', input.error] : []),
    '', '当前页原始 Markdown：', page.markdown,
  ].join('\n')
}
