import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, lstatSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { attachView, detachView, inspectView, runtimeDirectory, sameRuntimeVolume } = require('../desktop/runtime-view.cjs')
const desktopPnpm = fileURLToPath(new URL('../desktop/node_modules/pnpm/bin/pnpm.cjs', import.meta.url))
const markerName = '.slidev-studio-runtime-view.json'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-view-'))
  dirs.push(dir)
  const root = join(dir, 'project')
  const userData = join(dir, 'app')
  mkdirSync(root)
  mkdirSync(userData)
  const nm = join(root, 'node_modules')
  const makeRuntime = (name: string, version: string) => {
    const runtime = join(userData, 'runtimes', name)
    const modules = join(runtime, 'node_modules')
    for (const pkg of ['shared-pkg', '@scope/tool']) {
      const p = join(modules, pkg)
      mkdirSync(p, { recursive: true })
      writeFileSync(join(p, 'package.json'), JSON.stringify({ name: pkg, version, bin: pkg.endsWith('tool') ? { tool: 'cli.js' } : undefined }))
      writeFileSync(join(p, 'cli.js'), `console.log(${JSON.stringify(version)})`)
    }
    return runtime
  }
  const runtime = makeRuntime('one', '1.0.0')
  const other = makeRuntime('two', '2.0.0')
  const path = (...parts: string[]) => join(nm, ...parts)
  const attach = (selected = runtime) => attachView(root, selected, userData)
  const inspect = () => inspectView(root, userData)
  const detach = () => detachView(root, userData)
  return { dir, root, userData, nm, runtime, other, path, attach, inspect, detach }
}

it('attaches private root and scopes and switches baseline while preserving local caches', async () => {
  const f = fixture()
  expect(await f.inspect()).toEqual({ kind: 'missing' })
  expect(await f.attach()).toMatchObject({ kind: 'managed', reused: false })
  expect(lstatSync(f.nm).isDirectory()).toBe(true)
  expect(lstatSync(f.path('@scope')).isDirectory()).toBe(true)
  expect(lstatSync(f.path('@scope/tool')).isSymbolicLink()).toBe(true)
  expect(lstatSync(f.path('.bin')).isDirectory()).toBe(true)
  expect(lstatSync(f.path('.bin/tool')).isFile()).toBe(true)
  if (process.platform === 'win32') {
    expect(readFileSync(f.path('.bin/tool.cmd'), 'utf8')).toContain('node "%~dp0..\\@scope\\tool\\cli.js"')
  }
  else {
    expect(execFileSync(f.path('.bin/tool'), [], { cwd: f.root, encoding: 'utf8' }).trim()).toBe('1.0.0')
  }
  mkdirSync(f.path('.vite'))
  writeFileSync(f.path('.vite/cache'), 'keep')
  expect(await f.attach()).toMatchObject({ reused: true })
  expect(await f.attach(f.other)).toMatchObject({ reused: false, runtimeRoot: f.other })
  expect(JSON.parse(readFileSync(f.path('shared-pkg/package.json'), 'utf8')).version).toBe('2.0.0')
  expect(readFileSync(f.path('.vite/cache'), 'utf8')).toBe('keep')
  expect(await f.detach()).toMatchObject({ kind: 'detached' })
  expect(existsSync(f.path('@scope/tool'))).toBe(false)
  expect(readFileSync(f.path('.vite/cache'), 'utf8')).toBe('keep')
  expect(await f.inspect()).toEqual({ kind: 'missing' })
  expect(await f.attach()).toMatchObject({ kind: 'managed', reused: false })
  expect(readFileSync(f.path('.vite/cache'), 'utf8')).toBe('keep')
})

it('refuses unrelated root/scope symlinks, and forged project markers', async () => {
  const f = fixture()
  await expect(detachView(f.runtime, f.userData)).rejects.toThrow('全局运行时内部')
  symlinkSync(join(f.runtime, 'node_modules'), f.nm, process.platform === 'win32' ? 'junction' : 'dir')
  expect(await f.attach()).toEqual({ kind: 'external' })
  expect(await f.detach()).toEqual({ kind: 'external', removed: 0 })
  unlinkSync(f.nm)
  mkdirSync(f.nm)
  symlinkSync(join(f.runtime, 'node_modules/@scope'), f.path('@scope'), process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(f.path(markerName), JSON.stringify({ version: 1, entries: [{ name: '@scope/tool', kind: 'link', target: join(f.runtime, 'node_modules/@scope/tool') }] }))
  expect(await f.attach()).toEqual({ kind: 'external' })
  expect(await f.detach()).toEqual({ kind: 'external', removed: 0 })
  expect(existsSync(join(f.runtime, 'node_modules/@scope/tool/package.json'))).toBe(true)
  expect(lstatSync(f.path('@scope')).isSymbolicLink()).toBe(true)
})

it('repairs missing registered entries but never replaces externally changed nodes', async () => {
  const f = fixture()
  await f.attach()
  unlinkSync(f.path('@scope/tool'))
  expect(await f.inspect()).toMatchObject({ kind: 'managed', incomplete: true })
  expect(await f.attach()).toMatchObject({ kind: 'managed', reused: false })
  expect(lstatSync(f.path('@scope/tool')).isSymbolicLink()).toBe(true)
  unlinkSync(f.path('shared-pkg'))
  mkdirSync(f.path('shared-pkg'))
  writeFileSync(f.path('shared-pkg/user.txt'), 'user data')
  expect(await f.inspect()).toEqual({ kind: 'external' })
  expect(await f.attach(f.other)).toEqual({ kind: 'external' })
  expect(await f.detach()).toMatchObject({ kind: 'external' })
  expect(readFileSync(f.path('shared-pkg/user.txt'), 'utf8')).toBe('user data')
  expect(existsSync(f.path('@scope/tool'))).toBe(false)
})

it('detaches still-matching registrations but never traverses replaced scope parents', async () => {
  const f = fixture()
  await f.attach()
  renameSync(f.path('@scope'), f.path('@scope-old'))
  const outside = join(f.dir, 'foreign-scope')
  mkdirSync(outside)
  symlinkSync(join(f.runtime, 'node_modules/@scope/tool'), join(outside, 'tool'), process.platform === 'win32' ? 'junction' : 'dir')
  symlinkSync(outside, f.path('@scope'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(await f.inspect()).toEqual({ kind: 'external' })
  expect(await f.detach()).toMatchObject({ kind: 'external' })
  expect(existsSync(f.path('shared-pkg'))).toBe(false)
  expect(lstatSync(join(outside, 'tool')).isSymbolicLink()).toBe(true)
  expect(lstatSync(f.path('@scope-old/tool')).isSymbolicLink()).toBe(true)
})

it('does not authorize a copied manifest against a different node_modules inode', async () => {
  const f = fixture()
  await f.attach()
  renameSync(f.nm, join(f.root, 'old_modules'))
  mkdirSync(f.nm)
  writeFileSync(f.path(markerName), 'copied marker')
  symlinkSync(join(f.runtime, 'node_modules/shared-pkg'), f.path('shared-pkg'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(await f.detach()).toEqual({ kind: 'external', removed: 0 })
  expect(lstatSync(f.path('shared-pkg')).isSymbolicLink()).toBe(true)
})

it('rolls back partial creation and restores the prior view if a replacement fails', async () => {
  const f = fixture()
  const fs = require('node:fs')
  const realLink = fs.symlinkSync
  let count = 0
  const spy = vi.spyOn(fs, 'symlinkSync').mockImplementation((...args: any[]) => {
    if (++count === 2) throw new Error('simulated disk error')
    return realLink(...args)
  })
  await expect(f.attach()).rejects.toThrow('simulated disk error')
  expect(existsSync(f.nm)).toBe(false)
  spy.mockRestore()
  await f.attach()
  count = 0
  vi.spyOn(fs, 'symlinkSync').mockImplementation((...args: any[]) => {
    if (++count === 2) throw new Error('simulated replacement error')
    return realLink(...args)
  })
  await expect(f.attach(f.other)).rejects.toThrow('simulated replacement error')
  expect(await f.inspect()).toMatchObject({ kind: 'managed', runtimeRoot: f.runtime, incomplete: false })
  expect(JSON.parse(readFileSync(f.path('shared-pkg/package.json'), 'utf8')).version).toBe('1.0.0')
})

// The root CI installation does not install the independent desktop toolchain.
it.skipIf(!existsSync(desktopPnpm))('runs project bins and safely detaches after a real desktop pnpm add', async () => {
  const f = fixture()
  const source = join(f.dir, 'local-source')
  const extra = join(f.dir, 'extra')
  mkdirSync(source)
  mkdirSync(extra)
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'shared-pkg', version: '1.0.0' }))
  writeFileSync(join(source, 'local.txt'), 'project version')
  writeFileSync(join(extra, 'package.json'), JSON.stringify({ name: 'extra-pkg', version: '1.0.0' }))
  writeFileSync(join(f.root, 'package.json'), JSON.stringify({ name: 'project', scripts: { build: 'tool' }, dependencies: { 'shared-pkg': 'file:../local-source' } }))
  await f.attach()
  const shared = join(f.runtime, 'node_modules/shared-pkg')
  const before = readFileSync(join(shared, 'package.json'), 'utf8')
  const pnpm = desktopPnpm
  expect(execFileSync(process.execPath, [pnpm, 'run', 'build'], { cwd: f.root, encoding: 'utf8' })).toContain('1.0.0')
  execFileSync(process.execPath, [pnpm, 'add', 'file:../extra', '--offline', '--ignore-scripts', '--config.confirm-modules-purge=false', '--config.manage-package-manager-versions=false', '--store-dir', join(f.dir, 'store')], {
    cwd: f.root, encoding: 'utf8', timeout: 30000, env: { ...process.env, CI: 'true' },
  })
  expect(readFileSync(join(shared, 'package.json'), 'utf8')).toBe(before)
  expect(existsSync(join(shared, 'local.txt'))).toBe(false)
  expect(await f.inspect()).toEqual({ kind: 'external' })
  const detached = await f.detach()
  expect(detached).toMatchObject({ kind: 'external' })
  expect(existsSync(f.path('extra-pkg/package.json'))).toBe(true)
  // pnpm treats an existing junction as an external link and omits it from
  // the lockfile. The app must switch to a normal non-frozen installation.
  execFileSync(process.execPath, [pnpm, 'install', '--no-frozen-lockfile', '--offline', '--ignore-scripts', '--config.confirm-modules-purge=false', '--config.manage-package-manager-versions=false', '--store-dir', join(f.dir, 'store')], {
    cwd: f.root, encoding: 'utf8', timeout: 30000, env: { ...process.env, CI: 'true' },
  })
  expect(readFileSync(f.path('shared-pkg/local.txt'), 'utf8')).toBe('project version')
  expect(readFileSync(join(shared, 'package.json'), 'utf8')).toBe(before)
})


it('rolls back a partial write to a private bin shim or receipt publication', async () => {
  const f = fixture()
  const fs = require('node:fs')
  const realWrite = fs.writeFileSync
  const writing = vi.spyOn(fs, 'writeFileSync').mockImplementation((...args: any[]) => {
    if (typeof args[0] === 'number') {
      realWrite(args[0], 'partial')
      throw new Error('simulated partial bin write')
    }
    return realWrite(...args)
  })
  await expect(f.attach()).rejects.toThrow('simulated partial bin write')
  expect(existsSync(f.nm)).toBe(false)
  writing.mockRestore()
  const realRename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((...args: any[]) => {
    if (String(args[1]).includes('runtime-views')) throw new Error('receipt publication error')
    return realRename(...args)
  })
  await expect(f.attach()).rejects.toThrow('receipt publication error')
  expect(existsSync(f.nm)).toBe(false)
})

it('keeps Windows shared baselines on the project drive, while sharing across projects on that drive', () => {
  const profile = String.raw`C:\Users\Administrator\AppData\Local\Slidev Studio`
  const one = String.raw`G:\dev\slidev-projects\新的演示3`
  const two = String.raw`g:\other\另一份演示`
  const local = runtimeDirectory(one, profile, 'win32')
  expect(local).toMatch(/^G:\\.slidev-studio-runtime\\[a-f0-9]+\\runtimes$/i)
  expect(runtimeDirectory(two, profile, 'win32').toLowerCase()).toBe(local.toLowerCase())
  expect(runtimeDirectory(String.raw`c:\deck`, profile, 'win32')).toBe(profile + String.raw`\runtimes`)
  expect(sameRuntimeVolume(String.raw`C:\deck`, 'c:/Users/Administrator/AppData/Local/Slidev Studio', 'win32')).toBe(true)
  expect(sameRuntimeVolume(String.raw`\\?\C:\deck`, profile, 'win32')).toBe(true)
  expect(sameRuntimeVolume(one, profile, 'win32')).toBe(false)
  expect(sameRuntimeVolume(one, local, 'win32')).toBe(true)
  expect(sameRuntimeVolume('/tmp/projects', '/tmp/Slidev Studio', 'linux')).toBe(true)
})
