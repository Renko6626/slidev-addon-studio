import type { ResolvedSlidevOptions } from '@slidev/types'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { StudioError } from '../shared/errors'
import { assetKind, assetLimitMiB } from '../shared/assets'
import type { AssetKind } from '../shared/assets'

/** Assets live in the deck's own public directory. */
export interface AssetEntry {
  url: string
  name: string
  size: number
  kind: AssetKind
  revision: string
}

export function assetRoot(options: ResolvedSlidevOptions) {
  return join(options.userRoot, 'public')
}

function unsafeAsset(): never {
  throw new StudioError('assetUnsafePath', 'Asset path is not a regular file inside the project public directory.')
}

/** Resolve the trusted root and walk only real directories; never follow a
 * symlink in public/ or any of the target's intermediate path segments. */
function publicDirectory(options: ResolvedSlidevOptions, parts: string[], create = false): string {
  let directory = realpathSync(options.userRoot)
  if (!lstatSync(directory).isDirectory()) unsafeAsset()
  for (const part of ['public', ...parts]) {
    directory = join(directory, part)
    if (create) {
      try { mkdirSync(directory) }
      catch (error: any) { if (error.code !== 'EEXIST') throw error }
    }
    const info = lstatSync(directory)
    if (info.isSymbolicLink() || !info.isDirectory()) unsafeAsset()
  }
  return directory
}

function fileVersion(file: string) {
  const info = lstatSync(file, { bigint: true })
  if (!info.isFile() || info.isSymbolicLink()) unsafeAsset()
  return { size: Number(info.size), revision: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') }
}

export async function listAssets(options: ResolvedSlidevOptions): Promise<AssetEntry[]> {
  const assets: AssetEntry[] = []
  try { publicDirectory(options, []) }
  catch (error: any) {
    if (error.code === 'ENOENT') return assets
    throw error
  }
  async function walk(parts: string[]) {
    const directory = publicDirectory(options, parts)
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk([...parts, entry.name])
      else if (entry.isFile()) {
        const kind = assetKind(entry.name)
        if (!kind) continue
        const fields = fileVersion(join(publicDirectory(options, parts), entry.name))
        assets.push({ url: assetUrl([...parts, entry.name].join('/')), name: entry.name, kind, ...fields })
      }
    }
  }
  await walk([])
  return assets.sort((a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url))
}

export interface UploadPayload {
  name: string
  /** Base64 payload, with or without a data: prefix. */
  data: string
  dir?: string
}

function decodeAsset(data: string, limit: number, strict = false) {
  if (typeof data !== 'string') throw new StudioError('assetInvalidData', 'Invalid asset data.')
  const base64 = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data
  if (base64.length > Math.ceil(limit * 1024 * 1024 / 3) * 4)
    throw new StudioError('assetTooLarge', `File is larger than ${limit} MiB`, { size: limit })
  if (strict && (!base64 || base64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(base64) || !/^[^=]+={0,2}$/.test(base64)))
    throw new StudioError('assetInvalidData', 'Invalid asset data.')
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.byteLength > limit * 1024 * 1024)
    throw new StudioError('assetTooLarge', `File is larger than ${limit} MiB`, { size: limit })
  return buffer
}

export async function saveAsset(options: ResolvedSlidevOptions, payload: UploadPayload): Promise<AssetEntry> {
  const file = basename(payload.name.replace(/\\/g, '/')).replace(/[ .]+$/, '')
  const kind = assetKind(file)
  if (!kind)
    throw new StudioError('unsupportedAssetType', `Unsupported file type "${extname(payload.name) || payload.name}"`, { type: extname(payload.name) || payload.name })
  const dir = process.env.SLIDEV_STUDIO_ASSET_DIR ?? payload.dir ?? ''
  return { ...await savePublicFile(options, payload, dir, assetLimitMiB(kind)), kind }
}

/** Shared disk naming for media and explicitly imported project fonts. */
export async function savePublicFile(options: ResolvedSlidevOptions, payload: UploadPayload, directory: string, limit: number) {
  const file = basename(payload.name.replace(/\\/g, '/')).replace(/[ .]+$/, '')
  const ext = extname(file).toLowerCase()
  const buffer = decodeAsset(payload.data, limit)
  const dir = sanitizeSegment(directory)
  const parts = dir ? dir.split('/') : []
  const targetDir = publicDirectory(options, parts, true)
  const sanitized = sanitizeFileName(file, ext)
  const stem = sanitized.slice(0, sanitized.length - ext.length)
  for (let counter = 0; ; counter++) {
    const name = counter ? `${stem}-${counter}${ext}` : sanitized
    const path = join(targetDir, name)
    try { writeFileSync(path, buffer, { flag: 'wx' }) }
    catch (error: any) {
      if (error.code === 'EEXIST') continue
      throw error
    }
    return { url: assetUrl([...parts, name].join('/')), name, ...fileVersion(path) }
  }
}

export interface ReplaceAssetPayload {
  url: string
  revision: string
  name: string
  data: string
}

/** Replace bytes without renaming the public URL. Refuse a stale inventory
 * entry, malformed URL, linked file, or changed file before the final rename. */
export async function replaceAsset(options: ResolvedSlidevOptions, payload: ReplaceAssetPayload): Promise<AssetEntry> {
  const parts = assetPathParts(payload.url) ?? unsafeAsset()
  if (!parts.length) unsafeAsset()
  const name = parts.pop()!
  const kind = assetKind(name)
  if (!kind || typeof payload.name !== 'string' || extname(payload.name).toLowerCase() !== extname(name).toLowerCase())
    throw new StudioError('assetTypeMismatch', 'Choose a replacement with the same file extension.', { type: extname(name) })
  const changed = () => new StudioError('assetChanged', 'Asset changed since the inventory was loaded. Refresh and retry.')
  let directory: string
  try { directory = publicDirectory(options, parts) }
  catch (error: any) {
    if (error.code === 'ENOENT') throw changed()
    throw error
  }
  const path = join(directory, name)
  function verify() {
    try {
      if (publicDirectory(options, parts) !== directory) unsafeAsset()
      if (fileVersion(path).revision !== payload.revision) throw changed()
    }
    catch (error: any) {
      if (error.code === 'ENOENT') throw changed()
      throw error
    }
  }
  verify()
  accessSync(path, constants.W_OK)
  const buffer = decodeAsset(payload.data, assetLimitMiB(kind), true)
  const temp = join(directory, `.studio-asset-${randomUUID()}.tmp`)
  try {
    const mode = lstatSync(path).mode & 0o777
    writeFileSync(temp, buffer, { flag: 'wx', mode })
    chmodSync(temp, mode)
    verify()
    renameSync(temp, path)
  }
  finally {
    rmSync(temp, { force: true })
  }
  return { url: assetUrl([...parts, name].join('/')), name, kind, ...fileVersion(path) }
}

function sanitizeFileName(file: string, ext: string) {
  let stem = file.slice(0, file.length - ext.length)
    .replace(/[\u0000-\u001f<>:"/\\|?*#%]+/g, '-')
    .replace(/[ .]+$/, '') || 'asset'
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem))
    stem = `asset-${stem}`
  return `${stem}${ext}`
}

/** File names stay readable on disk; URL syntax is escaped per path segment. */
export function assetUrl(path: string) {
  return `/${path.split(/[\\/]/).map(encodeURIComponent).join('/')}`
}

/** Accept only an absolute public URL; decode each segment exactly once. */
export function assetPathParts(url: string): string[] | null {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || /[?#\\]/.test(url))
    return null
  try {
    const parts = url.slice(1).split('/').map(decodeURIComponent)
    return parts.every(part => part && part !== '.' && part !== '..' && !/[\/\\\u0000-\u001f<>:"|?*]/.test(part) && !/[ .]$/.test(part)) ? parts : null
  }
  catch { return null }
}

function sanitizeSegment(dir: string) {
  return dir.split(/[\\/]/).map(part => part.replace(/[^\w\-]+/g, ''))
    .filter(part => part && part !== '.' && part !== '..').join('/')
}
