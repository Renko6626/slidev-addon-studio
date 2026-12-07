import type { ResolvedSlidevOptions, SourceSlideInfo } from '@slidev/types'
import type { AssetInventory, AssetReference } from '../shared/assets'
import { statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { assetKind } from '../shared/assets'
import { scanTags } from '../shared/html-scan'
import { assetPathParts, assetRoot, assetUrl, listAssets } from './assets'

const portable = (path: string) => path.split(sep).join('/')
const sourceKey = (source: SourceSlideInfo) => `${source.filepath}\0${source.index}`
const blank = (text: string) => text.replace(/[^\n]/g, ' ')

function isFile(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

function within(root: string, path: string) {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Resolve static local media URLs, including paths already prefixed by
 * Vite's base. Relative imports outside the project are not inventoried. */
function localReference(options: ResolvedSlidevOptions, source: SourceSlideInfo, input: string) {
  const value = input.trim().replace(/&amp;/gi, '&')
  if (!value || /^(?:[\w+.-]+:|\/\/|#|~|@)/.test(value) || /[{}`$\\]/.test(value)) return
  const pathname = value.split(/[?#]/)[0]
  if (!pathname || !assetKind(pathname)) {
    try { if (!assetKind(decodeURIComponent(pathname))) return }
    catch { return }
  }
  const root = resolve(options.userRoot)
  const publicRoot = assetRoot(options)
  if (pathname.startsWith('/')) {
    const base = (options.base || '/').replace(/\/$/, '')
    const stripped = base && pathname.startsWith(base + '/') ? pathname.slice(base.length) : pathname
    let parts = assetPathParts(stripped)
    if (!parts) return
    // Theme and addon public files are valid render targets, but not editable
    // project assets. Exclude them from the missing list.
    const roots = [publicRoot, ...(options.roots ?? []).map(root => join(root, 'public'))]
    const exists = (segments: string[]) => roots.some(dir => isFile(join(dir, ...segments)))
    if (pathname !== stripped && !exists(parts)) {
      const direct = assetPathParts(pathname)
      if (direct && exists(direct)) parts = direct
    }
    const publicExists = exists(parts)
    const projectPath = join(root, ...parts)
    if (!publicExists && isFile(projectPath))
      return { url: portable(relative(root, projectPath)), exists: true, scope: 'project' as const }
    return { url: assetUrl(parts.join('/')), exists: publicExists, scope: 'public' as const }
  }
  let decoded: string
  try { decoded = decodeURIComponent(pathname) }
  catch { return }
  if (/[\\\u0000-\u001f<>:"|?*]/.test(decoded)) return
  const path = resolve(dirname(source.filepath), decoded)
  if (!within(root, path)) return
  if (within(publicRoot, path)) {
    return { url: assetUrl(portable(relative(publicRoot, path))), exists: isFile(path), scope: 'public' as const }
  }
  // Bundled imports beside Markdown are read-only in the asset inventory;
  // report both valid files and missing references without treating them as
  // public URLs.
  return { url: portable(relative(root, path)), exists: isFile(path), scope: 'project' as const }
}


/** Studio writes string-valued component props as Vue bindings. Parse only
 * a literal string (optionally passed to Slidev's known base-path helper). */
function boundString(raw: string): string | null {
  const decoded = raw.replace(/&(quot|apos|#39|amp|lt|gt);/g, (_, key: string) => ({
    quot: '"', apos: "'", '#39': "'", amp: '&', lt: '<', gt: '>',
  })[key] ?? '').trim()
  const value = decoded.match(/^\$withBase\(\s*([\s\S]+?)\s*\)$/)?.[1] ?? decoded
  try {
    const parsed = JSON.parse(value)
    if (typeof parsed === 'string') return parsed
  }
  catch { /* Permit plain single-quoted JS literals too. */ }
  const single = value.match(/^'((?:[^'\\]|\\['\\])*)'$/)
  return single ? single[1].replace(/\\(['\\])/g, '$1') : null
}

function staticCandidates(source: SourceSlideInfo): { value: string, line: number }[] {
  const raw = source.raw.replace(/\r\n/g, '\n')
  const candidates: { value: string, line: number }[] = []
  function add(value: string, offset: number) {
    candidates.push({ value, line: source.start + raw.slice(0, offset).split('\n').length })
  }
  function urls(text: string, start: number) {
    for (const match of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi))
      add(match[1] ?? match[2] ?? match[3], start + match.index!)
  }
  // Source ranges include the opening frontmatter delimiter. YAML keys in
  // code examples later in the slide are not slide configuration.
  const boundary = Math.max(0, source.contentStart - source.start)
  const frontmatter = source.frontmatterStyle === 'yaml'
    ? raw.match(/^\s*```ya?ml\b[\s\S]*?\n[ \t]*```/)?.[0] ?? ''
    : raw.split('\n').slice(0, boundary).join('\n')
  for (const match of frontmatter.matchAll(/^\s*(?:background|backgroundImage|background-image|image|imageSrc|image-src|poster|src)\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\n#]*))/gim)) {
    const value = match[1] ?? match[2] ?? match[3]
    const offset = match.index! + match[0].indexOf(value)
    if (/^\s*url\(/i.test(value)) urls(value, offset)
    else add(value, offset)
  }
  // Preserve source offsets while excluding comments, frontmatter, fenced
  // code and inline code. Only static authored attributes and bound string
  // literals are inventoried; no component expression is evaluated.
  const body = blank(frontmatter) + raw.slice(frontmatter.length)
  const visible = body
    .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
    .replace(/^\s*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, blank)
    .replace(/(`+)[^\n]*?\1/g, blank)

  const labelKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()
  const definitions = new Map<string, string>()
  const markdown = visible.replace(/^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]+)>|((?:[^\s()]|\([^()]*\))+))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*$/gm, (match, label: string, angle?: string, bare?: string) => {
    const key = labelKey(label)
    if (!definitions.has(key)) definitions.set(key, angle ?? bare ?? '')
    return blank(match)
  })
  // Inline links are removed from the reference-style pass so their labels
  // cannot accidentally match a definition. Shortcut and collapsed references
  // are only included when a literal definition was found in this slide.
  const referencesOnly = markdown.replace(/!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:[^\s()]|\([^()]*\))+))(?:\s+["'][^\n]*?["'])?\s*\)/g, (match, angle: string | undefined, bare: string | undefined, offset: number) => {
    add(angle ?? bare ?? '', offset)
    return blank(match)
  })
  for (const match of referencesOnly.matchAll(/!?\[([^\]\n]+)\](?:[ \t]*\[([^\]\n]*)\])?(?![\[(])/g)) {
    const destination = definitions.get(labelKey(match[2] || match[1]))
    if (destination) add(destination, match.index!)
  }

  for (const tag of scanTags(visible)) {
    const offset = tag.start + 1 + tag.name.length
    for (const match of tag.attrs.matchAll(/(?:^|\s)((?::|v-bind:)?[\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
      const key = match[1].replace(/^(?::|v-bind:)/, '').toLowerCase()
      const rawValue = match[2] ?? match[3] ?? match[4]
      const value = /^(?::|v-bind:)/.test(match[1]) ? boundString(rawValue) : rawValue
      if (value === null) continue
      const at = offset + match.index! + match[0].indexOf(rawValue)
      if (key === 'style' || /^\s*url\(/i.test(value)) urls(value, at)
      else if (key === 'srcset') {
        // Native srcset URLs are separated by a comma and optional descriptor.
        if (!/^\s*data:/i.test(value))
          for (const item of value.matchAll(/(?:^|,)\s*([^,\s]+)[^,]*/g))
            add(item[1], at + item.index! + item[0].indexOf(item[1]))
      }
      else if (['src', 'poster', 'href', 'image', 'image-src', 'imagesrc', 'background', 'background-image', 'backgroundimage', 'background-src', 'backgroundsrc'].includes(key)) add(value, at)
    }
  }
  for (const match of visible.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi))
    urls(match[1], match.index! + match[0].indexOf(match[1]))
  return candidates.sort((a, b) => a.line - b.line)
}

export async function assetInventory(options: ResolvedSlidevOptions): Promise<AssetInventory> {
  const assets = await listAssets(options)
  const visible = new Map<string, number[]>()
  for (const [index, slide] of (options.data?.slides ?? []).entries()) {
    for (const source of [slide.source, ...(slide.importChain ?? [])]) {
      const key = sourceKey(source)
      const pages = visible.get(key) ?? []
      if (!pages.includes(index + 1)) pages.push(index + 1)
      visible.set(key, pages)
    }
  }
  const references = new Map<string, AssetReference[]>()
  const missing = new Set<string>()
  const projectAssets = new Set<string>()
  for (const markdown of Object.values(options.data?.markdownFiles ?? {})) {
    for (const source of markdown.slides) {
      for (const candidate of staticCandidates(source)) {
        const local = localReference(options, source, candidate.value)
        if (!local) continue
        const list = references.get(local.url) ?? []
        const file = portable(relative(options.userRoot, source.filepath))
        if (!list.some(item => item.file === file && item.line === candidate.line))
          list.push({ file, line: candidate.line, pages: visible.get(sourceKey(source)) ?? [] })
        references.set(local.url, list)
        if (!local.exists) missing.add(local.url)
        else if (local.scope === 'project') projectAssets.add(local.url)
      }
    }
  }
  return {
    root: assetRoot(options),
    projectAssets: [...projectAssets].sort().map(path => ({ path, references: references.get(path)! })),
    assets: assets.map(asset => ({ ...asset, references: references.get(asset.url) ?? [] })),
    missing: [...missing].sort().map(url => ({ url, references: references.get(url)! })),
  }
}
