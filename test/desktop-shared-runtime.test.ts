import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedSlidevOptions } from '@slidev/types'
import JSZip from 'jszip'
import { afterEach, expect, it, vi } from 'vitest'
import { exportProject } from '../node/project'

const require = createRequire(import.meta.url)
const { prepareSharedRuntime, baselineFamily, baselineId } = require('../desktop/shared-runtime.cjs')
const { createProject, enableStudio, standardManifest, saveProjectCopy } = require('../desktop/projects.cjs')
const { packageIntegrity, STUDIO_PACKAGE } = require('../desktop/studio-packages.cjs')
const { exportRuntimePack } = require('../desktop/scripts/runtime-pack.cjs')
const roots: string[] = []
const toolchain = { platform: process.platform, arch: process.arch, nodeVersion: process.versions.node, pnpmVersion: '10.33.0' }
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function writeBundle(resources: string, version: string) {
  const bytes = Buffer.from('Archive for ' + version)
  const bundle = join(resources, 'offline', toolchain.platform + '-' + toolchain.arch)
  await mkdir(join(bundle, 'store', 'v10'), { recursive: true })
  await writeFile(join(resources, 'studio-package.json'), JSON.stringify({ name: STUDIO_PACKAGE, version, integrity: packageIntegrity(bytes) }))
  await writeFile(join(resources, 'slidev-addon-studio.tgz'), bytes)
  await writeFile(join(bundle, 'package.json'), JSON.stringify(standardManifest(version)))
  await writeFile(join(bundle, 'pnpm-lock.yaml'), 'baseline-lock-' + version)
  await writeFile(join(bundle, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  await writeFile(join(bundle, 'store-seed.json'), '{}')
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'studio-shared-'))
  roots.push(root)
  const resources = join(root, 'app')
  const userData = join(root, 'profile')
  await mkdir(join(resources, 'template'), { recursive: true })
  await writeFile(join(resources, 'template/slides.md'), '# Draft')
  await writeBundle(resources, '0.5.5')
  const pack = await exportRuntimePack(resources, join(root, 'standalone-pack'))
  const runPnpm = vi.fn(async (cwd: string, args: string[]) => {
    const { devDependencies } = JSON.parse(await readFile(join(cwd, 'package.json'), 'utf8'))
    if (args.includes('--lockfile-only')) {
      await writeFile(join(cwd, 'pnpm-lock.yaml'), 'online-' + devDependencies['slidev-addon-studio'])
      return
    }
    const modules = join(cwd, 'node_modules')
    await mkdir(join(modules, '@slidev/cli/bin'), { recursive: true })
    await writeFile(join(modules, '@slidev/cli/package.json'), '{"name":"@slidev/cli"}')
    await writeFile(join(modules, '@slidev/cli/bin/slidev.mjs'), '// cli')
    await mkdir(join(modules, 'slidev-addon-studio'))
    const version = devDependencies['slidev-addon-studio'].match(/([\d.]+)\.tgz$/)[1]
    await writeFile(join(modules, 'slidev-addon-studio/package.json'), JSON.stringify({ name: STUDIO_PACKAGE, version }))
  })
  const options = { userData, toolchain, runPnpm, runtimePack: pack }
  return { root, resources, options, runPnpm }
}

it('separates all baseline inputs without depending on dependency key order', () => {
  const manifest = standardManifest('0.5.5')
  const id = (tools = toolchain, deps = manifest.devDependencies, lock = 'lock', integrity = 'tar') =>
    baselineId(baselineFamily(tools, { devDependencies: deps }, integrity), Buffer.from(lock))
  for (const key of Object.keys(toolchain)) expect(id({ ...toolchain, [key]: 'different' })).not.toBe(id())
  expect(id(toolchain, { ...manifest.devDependencies, vue: 'different' })).not.toBe(id())
  expect(id(toolchain, manifest.devDependencies, 'other lock')).not.toBe(id())
  expect(id(toolchain, manifest.devDependencies, 'lock', 'other archive')).not.toBe(id())
  expect(id(toolchain, Object.fromEntries(Object.entries(manifest.devDependencies).reverse()))).toBe(id())
})

it('seeds from a detached pack, reopens without it, and exports only portable source', async () => {
  const { root, resources, options, runPnpm } = await fixture()
  await rm(join(resources, 'offline'), { recursive: true })
  await rm(join(resources, 'studio-package.json'))
  await rm(join(resources, 'slidev-addon-studio.tgz'))
  const a = await createProject(join(root, 'a'), resources, { runtimePack: options.runtimePack })
  const b = await createProject(join(root, 'b'), resources, { runtimePack: options.runtimePack })
  const first = await prepareSharedRuntime(a, resources, options)
  expect(first).toMatchObject({ mode: 'shared', reused: false })
  expect(runPnpm.mock.calls[0][1]).toContain('--offline')
  await rm(options.runtimePack, { recursive: true })
  const second = await prepareSharedRuntime(b, resources, { ...options, runtimePack: undefined })
  expect(second).toMatchObject({ mode: 'shared', baselineId: first.baselineId, reused: true })
  expect(runPnpm).toHaveBeenCalledTimes(1)
  const { data } = await exportProject({ entry: a.entry, userWorkspaceRoot: a.root, data: { config: {}, slides: [] } } as unknown as ResolvedSlidevOptions)
  expect(Object.keys((await JSZip.loadAsync(data)).files).sort()).toEqual([
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'slides.md', 'vendor/', 'vendor/slidev-addon-studio-0.5.5.tgz',
  ])
  const copy = join(root, 'copy')
  await saveProjectCopy(data, copy, a.root)
  expect(await readdir(copy)).not.toContain('node_modules')
  expect(await readFile(join(copy, 'pnpm-lock.yaml'), 'utf8')).toBe('baseline-lock-0.5.5')
})

it('resolves a clean online baseline once and keeps the old one after an addon upgrade', async () => {
  const { root, resources, options, runPnpm } = await fixture()
  await rm(join(resources, 'offline'), { recursive: true })
  const online = { ...options, runtimePack: undefined }
  const first = await createProject(join(root, 'one'), resources)
  const old = await createProject(join(root, 'two'), resources)
  const original = await prepareSharedRuntime(first, resources, online)
  expect(original.mode).toBe('shared')
  expect((await prepareSharedRuntime(old, resources, online)).baselineId).toBe(original.baselineId)
  expect(runPnpm).toHaveBeenCalledTimes(2) // resolve lock + one installation
  await writeBundle(resources, '0.5.6')
  await rm(join(resources, 'offline'), { recursive: true })
  await enableStudio(first, resources)
  const upgraded = await prepareSharedRuntime(first, resources, { ...online, changed: true })
  expect(upgraded.mode).toBe('shared')
  expect(upgraded.baselineId).not.toBe(original.baselineId)
  expect((await prepareSharedRuntime(old, resources, online)).baselineId).toBe(original.baselineId)
  expect(JSON.parse(await readFile(join(old.root, 'node_modules/slidev-addon-studio/package.json'), 'utf8')).version).toBe('0.5.5')
})

it('does not import a modified lock, patched workspace or user-owned modules into the shared runtime', async () => {
  const { root, resources, options, runPnpm } = await fixture()
  const p = await createProject(join(root, 'custom'), resources, { runtimePack: options.runtimePack })
  const lock = join(p.root, 'pnpm-lock.yaml')
  await writeFile(lock, 'custom lock')
  expect(await prepareSharedRuntime(p, resources, options)).toBeNull()
  expect(await readFile(lock, 'utf8')).toBe('custom lock')
  await writeFile(lock, 'baseline-lock-0.5.5')
  await writeFile(join(p.root, 'pnpm-workspace.yaml'), 'packages:\n  - .\noverrides:\n  vue: beta\n')
  expect(await prepareSharedRuntime(p, resources, options)).toBeNull()
  await writeFile(join(p.root, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  await writeFile(join(p.root, '.pnpmfile.cjs'), 'module.exports = {}')
  expect(await prepareSharedRuntime(p, resources, options)).toBeNull()
  await rm(join(p.root, '.pnpmfile.cjs'))
  await mkdir(join(p.root, 'node_modules'))
  await writeFile(join(p.root, 'node_modules/user-file'), 'own')
  expect(await prepareSharedRuntime(p, resources, options)).toBeNull()
  expect(await readFile(join(p.root, 'node_modules/user-file'), 'utf8')).toBe('own')
  expect(runPnpm).not.toHaveBeenCalled()
})
