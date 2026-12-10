import type { ResolvedSlidevOptions } from '@slidev/types'
import type { GuideFileStatus, ProjectFile, ProjectGuidesStatus, ProjectInfo, SyncProjectGuidesResult } from '../shared/project'
import { lstat, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { StudioError } from '../shared/errors'

const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', 'dist', '.vite', '.cache', '.slidev', 'coverage',
  '.worktrees', '.superpowers', '.superdesign', '.local', '.pnpm-store',
])
const LOCAL_FILES = new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', '.DS_Store', 'Thumbs.db'])
const ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template'])

function excluded(name: string) {
  return EXCLUDED_DIRS.has(name) || LOCAL_FILES.has(name)
    || ((name === '.env' || name.startsWith('.env.')) && !ENV_EXAMPLES.has(name))
    || name.endsWith('.log')
}

function portable(path: string) { return path.split(sep).join('/') }
function outside(root: string, file: string) {
  const path = relative(root, file)
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
}

async function projectRoot(options: ResolvedSlidevOptions) {
  const start = dirname(resolve(options.entry))
  const boundary = resolve(options.userWorkspaceRoot || start)
  let current = start
  while (true) {
    try {
      const pkg = JSON.parse(await readFile(join(current, 'package.json'), 'utf8'))
      return { root: current, packageName: typeof pkg.name === 'string' ? pkg.name : '' }
    }
    catch (error: any) {
      if (error.code !== 'ENOENT') throw error
    }
    if (current === boundary || current === dirname(current) || outside(boundary, dirname(current)))
      return { root: start, packageName: '' }
    current = dirname(current)
  }
}

async function listFiles(root: string, directory = root): Promise<ProjectFile[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: ProjectFile[] = []
  for (const entry of entries) {
    if (excluded(entry.name)) continue
    const full = join(directory, entry.name)
    const file: ProjectFile = {
      name: entry.name, path: portable(relative(root, full)),
      kind: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : 'file',
    }
    if (entry.isDirectory()) file.children = await listFiles(root, full)
    if (entry.isFile() || entry.isDirectory() || entry.isSymbolicLink()) files.push(file)
  }
  return files.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name))
}

async function existingFile(path: string) {
  try { return (await stat(path)).isFile() ? path : undefined }
  catch { return undefined }
}

const GUIDE_TEMPLATES = {
  'AGENTS.md': fileURLToPath(new URL('../examples/human-agent/AGENTS.md', import.meta.url)),
  'CLAUDE.md': fileURLToPath(new URL('../examples/human-agent/CLAUDE.md', import.meta.url)),
} as const

function normalizeNewlines(text: string) {
  return text.replace(/\r\n/g, '\n').trim()
}

function isManagedGuideTemplate(file: 'AGENTS.md' | 'CLAUDE.md', text: string) {
  const normalized = normalizeNewlines(text)
  if (file === 'CLAUDE.md')
    return normalized === '@AGENTS.md' || normalized === '# Project instructions\n\n@AGENTS.md'
  const hasSkillRef = normalized.includes('node_modules/slidev-addon-studio/skills/studio-authoring/SKILL.md')
  if (!hasSkillRef) return false
  const isLegacyTemplate = normalized.startsWith('# 人机协同制作这份演示\n')
    && normalized.endsWith('浏览器默认最多截图，不自动点击或填写表单。')
  const isVersionedTemplate = normalized.startsWith('# Slidev Studio 人机协同制作（')
    && normalized.endsWith('交付说明可拖动、可编辑、需代码修改的入口与实际验证结果。')
  return isLegacyTemplate || isVersionedTemplate
}

async function classifyGuide(root: string, file: 'AGENTS.md' | 'CLAUDE.md', template: string): Promise<GuideFileStatus> {
  const full = join(root, file)
  try {
    const info = await lstat(full)
    if (!info.isFile()) return 'custom'
  }
  catch (error: any) {
    if (error.code === 'ENOENT') return 'missing'
    throw error
  }
  const content = await readFile(full, 'utf8')
  if (normalizeNewlines(content) === normalizeNewlines(template)) return 'current'
  return isManagedGuideTemplate(file, content) ? 'outdated' : 'custom'
}

async function readGuideTemplates() {
  const [agents, claude] = await Promise.all([
    readFile(GUIDE_TEMPLATES['AGENTS.md'], 'utf8'),
    readFile(GUIDE_TEMPLATES['CLAUDE.md'], 'utf8'),
  ])
  return { 'AGENTS.md': agents, 'CLAUDE.md': claude }
}

export async function readProject(options: ResolvedSlidevOptions): Promise<ProjectInfo> {
  const { root, packageName } = await projectRoot(options)
  const templates = await readGuideTemplates()
  const guidesStatus: ProjectGuidesStatus = {
    agents: await classifyGuide(root, 'AGENTS.md', templates['AGENTS.md']),
    claude: await classifyGuide(root, 'CLAUDE.md', templates['CLAUDE.md']),
  }
  return {
    name: options.data.config.title || packageName || basename(root),
    agentsGuide: await existingFile(join(root, 'AGENTS.md')),
    claudeGuide: await existingFile(join(root, 'CLAUDE.md')),
    studioSkill: await existingFile(fileURLToPath(new URL('../skills/studio-authoring/SKILL.md', import.meta.url))),
    guidesStatus,
    root, entry: portable(relative(root, resolve(options.entry))), files: await listFiles(root),
  }
}

export async function syncProjectGuides(options: ResolvedSlidevOptions): Promise<SyncProjectGuidesResult> {
  const { root } = await projectRoot(options)
  const templates = await readGuideTemplates()
  const written: ('AGENTS.md' | 'CLAUDE.md')[] = []
  const skipped: ('AGENTS.md' | 'CLAUDE.md')[] = []
  for (const file of ['AGENTS.md', 'CLAUDE.md'] as const) {
    const status = await classifyGuide(root, file, templates[file])
    if (status === 'missing' || status === 'outdated') {
      await writeFile(join(root, file), templates[file], 'utf8')
      written.push(file)
    }
    else if (status === 'custom') {
      skipped.push(file)
    }
  }
  return { project: await readProject(options), written, skipped }
}

export async function exportProject(options: ResolvedSlidevOptions): Promise<{ filename: string, data: Buffer }> {
  const project = await readProject(options)
  // Imported Markdown outside the directory would leave a valid-looking but
  // incomplete archive. Report it instead of inventing a relocation scheme.
  for (const slide of options.data.slides) {
    const file = slide.source?.filepath
    if (file && outside(project.root, resolve(file)))
      throw new StudioError('projectExternalSource', `Slide source is outside the project: ${file}`, { path: file })
    if (file && portable(relative(project.root, resolve(file))).split('/').some(excluded))
      throw new StudioError('projectExcludedSource', `Slide source is excluded from the archive: ${file}`, { path: file })
  }
  const zip = new JSZip()
  async function add(files: ProjectFile[]) {
    for (const file of files) {
      if (file.kind === 'link')
        throw new StudioError('projectLinkedFile', `Move linked files into the project before exporting: ${file.path}`, { path: file.path })
      if (file.kind === 'directory') {
        zip.folder(file.path)
        await add(file.children ?? [])
      }
      else {
        zip.file(file.path, await readFile(join(project.root, file.path)))
      }
    }
  }
  await add(project.files)
  const name = project.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 120) || 'slidev-project'
  return { filename: `${name}.zip`, data: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }) }
}
