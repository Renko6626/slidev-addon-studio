const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const allowedCaches = new Set(['.cache', '.vite', '.vite-temp', '.slidev'])
const namePattern = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
const localParent = name => name === '' || name === '.bin' || (name.startsWith('@') && namePattern.test(name.slice(1)))

function lstat(file) {
  try { return fs.lstatSync(file, { bigint: true }) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

function dirId(file) {
  const stat = lstat(file)
  return stat?.isDirectory() && stat.ino !== 0n ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null
}

function samePath(a, b) {
  // Windows junction readlink() may include the extended-length prefix.
  const normal = value => process.platform === 'win32'
    ? value.replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '') : value
  return path.relative(normal(a), normal(b)) === ''
}

function inside(parent, child) {
  const relative = path.relative(parent, child)
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

// Slidev 52.19 generates import.meta.glob proxies inside the project's
// node_modules. Across Windows drives they contain absolute C:/... globs.
// Vite 8.4.1's globSafeResolvedPath adds a '.' when the resolved path is
// identical to the glob, so those matches vanish (and POSIX relative imports
// would also be invalid). Keep the physical graph on the project's drive.
function sameRuntimeVolume(project, runtime, platform = process.platform) {
  if (platform !== 'win32') return true
  const volume = value => path.win32.parse(path.win32.normalize(value)
    .replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')).root.toLowerCase()
  return volume(project) === volume(runtime)
}

function runtimeDirectory(project, userData, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path
  if (sameRuntimeVolume(project, userData, platform)) return paths.join(userData, 'runtimes')
  const profile = createHash('sha256').update(paths.normalize(userData).toLowerCase()).digest('hex').slice(0, 16)
  return paths.join(paths.parse(project).root, '.slidev-studio-runtime', profile, 'runtimes')
}

function context(projectRoot, userData) {
  const project = fs.realpathSync(projectRoot)
  const central = path.join(userData, 'runtimes')
  for (const runtimes of new Set([central, runtimeDirectory(project, userData)])) {
    if (samePath(runtimes, project) || inside(runtimes, project))
      throw new Error('所选目录在全局运行时内部，不能作为工程准备依赖。')
    let reserved
    try { if (lstat(runtimes)) reserved = fs.realpathSync(runtimes) }
    catch (error) {
      // A Windows data drive may allow writes to the project's directory but
      // not to its root. Preparation will report this and install privately.
      if (runtimes !== central && ['EACCES', 'EPERM'].includes(error.code)) continue
      throw error
    }
    if (reserved && (samePath(reserved, project) || inside(reserved, project)))
      throw new Error('所选目录在全局运行时内部，不能作为工程准备依赖。')
  }
  const key = createHash('sha256').update(process.platform === 'win32' ? project.toLowerCase() : project).digest('hex')
  return { project, root: path.join(project, 'node_modules'), receipt: path.join(userData, 'runtime-views', key + '.json') }
}

// Ownership is recorded outside the project, bound to the real directories
// created by Studio. A copied marker or replaced node_modules cannot authorize
// any removals, even if it has the same package paths.
function readReceipt(ctx) {
  let record
  try {
    if (!lstat(ctx.receipt)?.isFile()) return
    record = JSON.parse(fs.readFileSync(ctx.receipt, 'utf8'))
  }
  catch { return }
  if (!record || record.project !== ctx.project || !record.rootId || dirId(ctx.root) !== record.rootId
    || !Array.isArray(record.groups) || (record.runtimeRoot !== null && (typeof record.runtimeRoot !== 'string' || !path.isAbsolute(record.runtimeRoot))))
    return
  const parents = new Set()
  for (const group of record.groups) {
    if (!group || typeof group.parent !== 'string' || !localParent(group.parent) || parents.has(group.parent)
      || typeof group.id !== 'string' || !group.id || !Array.isArray(group.entries))
      return
    parents.add(group.parent)
    const names = new Set()
    for (const entry of group.entries) {
      if (!entry || typeof entry.name !== 'string' || !namePattern.test(entry.name) || names.has(entry.name)) return
      names.add(entry.name)
      if (group.parent === '.bin') {
        if (typeof entry.content !== 'string') return
      }
      else if (typeof entry.target !== 'string' || !record.runtimeRoot || !path.isAbsolute(entry.target)
        || !inside(path.join(record.runtimeRoot, 'node_modules'), entry.target)) return
    }
  }
  return record
}

function groupPath(ctx, group) {
  const directory = path.join(ctx.root, group.parent)
  return dirId(directory) === group.id ? directory : undefined
}

function entryStatus(directory, entry) {
  const file = path.join(directory, entry.name)
  const stat = lstat(file)
  if (!stat) return 'missing'
  if (entry.target) {
    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(file)
      if (path.isAbsolute(target) && samePath(target, entry.target)) return 'match'
    }
  }
  else if (stat.isFile() && fs.readFileSync(file, 'utf8') === entry.content) return 'match'
  return 'foreign'
}

function isCache(root, name) {
  return allowedCaches.has(name) && lstat(path.join(root, name))?.isDirectory()
}

function stateOf(ctx) {
  if (!lstat(ctx.root)) return { kind: 'missing' }
  if (!dirId(ctx.root)) return { kind: 'external' }
  const record = readReceipt(ctx)
  if (!record) return { kind: 'external' }
  const known = new Set(record.groups.flatMap(group => group.parent ? [group.parent] : group.entries.map(entry => entry.name)))
  const external = { kind: 'external', record }
  if (fs.readdirSync(ctx.root).some(name => !known.has(name) && !isCache(ctx.root, name))) return external
  let incomplete = false
  for (const group of record.groups) {
    const directory = groupPath(ctx, group)
    if (!directory) {
      if (lstat(path.join(ctx.root, group.parent))) return external
      incomplete = true
      continue
    }
    if (group.parent) {
      const entries = new Set(group.entries.map(entry => entry.name))
      if (fs.readdirSync(directory).some(name => !entries.has(name))) return external
    }
    for (const entry of group.entries) {
      const status = entryStatus(directory, entry)
      if (status === 'foreign') return external
      if (status === 'missing') incomplete = true
    }
  }
  return record.runtimeRoot ? { kind: 'managed', record, incomplete } : { kind: 'missing', record }
}

async function inspectView(projectRoot, userData) {
  const { kind, record, incomplete } = stateOf(context(projectRoot, userData))
  return kind === 'managed' ? { kind, runtimeRoot: record.runtimeRoot, incomplete } : { kind }
}

function plan(runtimeRoot) {
  const modules = path.join(runtimeRoot, 'node_modules')
  if (!dirId(modules)) throw new Error('全局运行时没有真实 node_modules。')
  const groups = new Map(), bins = new Map()
  function register(parent, entry) {
    if (!groups.has(parent)) groups.set(parent, [])
    groups.get(parent).push(entry)
  }
  function add(parent, name) {
    if (!namePattern.test(name)) throw new Error(`运行时依赖名称无效：${name}`)
    const target = fs.realpathSync(path.join(modules, parent, name))
    if (!inside(modules, target) || !dirId(target)) throw new Error(`运行时依赖指向其他目录：${name}`)
    const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'))
    register(parent, { name, target })
    const declared = typeof pkg.bin === 'string' ? { [name]: pkg.bin } : pkg.bin
    for (const [command, script] of Object.entries(declared || {})) {
      if (!namePattern.test(command) || typeof script !== 'string') continue
      const scriptTarget = path.resolve(target, script)
      if (!inside(target, scriptTarget) || !fs.statSync(scriptTarget, { throwIfNoEntry: false })?.isFile()) continue
      const relative = path.relative(target, scriptTarget).split(path.sep).join('/')
      if (!/^[a-zA-Z0-9_./@+-]+$/.test(relative)) continue
      if (!bins.has(command)) bins.set(command, [parent, name, relative].filter(Boolean).join('/'))
    }
  }
  for (const name of fs.readdirSync(modules).sort()) {
    if (name.startsWith('.')) continue
    if (name.startsWith('@')) {
      if (!localParent(name) || !dirId(path.join(modules, name))) throw new Error(`运行时 scope 无效：${name}`)
      for (const child of fs.readdirSync(path.join(modules, name)).sort()) add(name, child)
    }
    else add('', name)
  }
  for (const [name, bin] of bins) {
    register('.bin', { name, content: `#!/bin/sh\nbasedir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec node "$basedir/../${bin}" "$@"\n` })
    if (process.platform === 'win32')
      register('.bin', { name: name + '.cmd', content: `@echo off\r\nnode "%~dp0..\\${bin.replaceAll('/', '\\')}" %*\r\n` })
  }
  return [...groups].map(([parent, entries]) => ({ parent, entries }))
}

function publish(ctx, record) {
  fs.mkdirSync(path.dirname(ctx.receipt), { recursive: true })
  const temp = ctx.receipt + '.' + randomUUID()
  try {
    fs.writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, ctx.receipt)
  }
  finally { if (lstat(temp)?.isFile()) fs.unlinkSync(temp) }
}

function removeOwned(ctx, record) {
  if (!record || dirId(ctx.root) !== record.rootId) return 0
  let removed = 0
  for (const group of record.groups) {
    if (dirId(ctx.root) !== record.rootId) break
    const directory = groupPath(ctx, group)
    if (!directory) continue
    for (const entry of group.entries) {
      if (entryStatus(directory, entry) !== 'match') continue
      fs.unlinkSync(path.join(directory, entry.name))
      removed++
    }
    if (group.parent && !fs.readdirSync(directory).length) fs.rmdirSync(directory)
  }
  return removed
}

function writeBin(file, content) {
  const fd = fs.openSync(file, 'wx', 0o755)
  const stat = fs.fstatSync(fd, { bigint: true })
  try { fs.writeFileSync(fd, content) }
  catch (error) {
    fs.closeSync(fd)
    const current = lstat(file)
    if (current?.isFile() && current.dev === stat.dev && current.ino === stat.ino) fs.unlinkSync(file)
    throw error
  }
  fs.closeSync(fd)
}

function materialize(ctx, runtimeRoot, groups) {
  const rootId = dirId(ctx.root)
  if (!rootId) throw new Error('工程 node_modules 不是真实目录。')
  const record = { project: ctx.project, rootId, runtimeRoot, groups: [] }
  try {
    for (const group of groups) {
      const directory = path.join(ctx.root, group.parent)
      if (dirId(ctx.root) !== rootId) throw new Error('工程依赖目录已改变。')
      if (group.parent) fs.mkdirSync(directory)
      const created = { parent: group.parent, id: dirId(directory), entries: [] }
      if (!created.id) throw new Error('无法确认依赖目录所有权。')
      record.groups.push(created)
      for (const entry of group.entries) {
        const file = path.join(directory, entry.name)
        if (entry.target) fs.symlinkSync(entry.target, file, process.platform === 'win32' ? 'junction' : 'dir')
        else writeBin(file, entry.content)
        created.entries.push(entry)
      }
    }
    publish(ctx, record)
  }
  catch (error) {
    removeOwned(ctx, record)
    throw error
  }
}

async function attachView(projectRoot, runtimeRoot, userData) {
  const ctx = context(projectRoot, userData)
  const state = stateOf(ctx)
  if (state.kind === 'external') return { kind: 'external' }
  const runtime = fs.realpathSync(runtimeRoot)
  if (!sameRuntimeVolume(ctx.project, runtime))
    throw new Error('Windows 的 Slidev 共享运行时必须与工程位于同一盘符。')
  if (samePath(runtime, ctx.project) || inside(ctx.project, runtime) || inside(runtime, ctx.project))
    throw new Error('全局运行时与工程路径重叠。')
  const groups = plan(runtime)
  if (!groups.length) throw new Error('全局运行时没有可用依赖。')
  const previous = state.record
  if (state.kind === 'managed' && !state.incomplete && samePath(previous.runtimeRoot, runtime)
    && JSON.stringify(previous.groups.map(({ parent, entries }) => ({ parent, entries }))) === JSON.stringify(groups))
    return { kind: 'managed', runtimeRoot: runtime, reused: true }

  const createdRoot = !lstat(ctx.root)
  if (createdRoot) {
    try { fs.mkdirSync(ctx.root) }
    catch (error) { if (error.code === 'EEXIST') return { kind: 'external' }; throw error }
  }
  const rootId = dirId(ctx.root)
  removeOwned(ctx, previous)
  try {
    materialize(ctx, runtime, groups)
  }
  catch (error) {
    // A failed switch restores the former registrations, without replacing
    // any newly appeared nodes. Failed rollback leaves the view external.
    if (previous && dirId(ctx.root) === rootId) {
      try { materialize(ctx, previous.runtimeRoot, previous.groups) }
      catch { fs.rmSync(ctx.receipt, { force: true }) }
    }
    if (createdRoot && dirId(ctx.root) === rootId && !fs.readdirSync(ctx.root).length) fs.rmdirSync(ctx.root)
    throw error
  }
  return { kind: 'managed', runtimeRoot: runtime, reused: false }
}

async function detachView(projectRoot, userData) {
  const ctx = context(projectRoot, userData)
  const state = stateOf(ctx)
  const record = state.record
  if (!record) return { kind: state.kind === 'missing' ? 'missing' : 'external', removed: 0 }
  const removed = removeOwned(ctx, record)
  if (dirId(ctx.root) !== record.rootId) return { kind: 'external', removed }
  const remaining = fs.readdirSync(ctx.root)
  if (!remaining.length) {
    fs.rmdirSync(ctx.root)
    fs.rmSync(ctx.receipt, { force: true })
    return { kind: 'detached', removed }
  }
  if (remaining.every(name => isCache(ctx.root, name))) {
    publish(ctx, { project: ctx.project, rootId: record.rootId, runtimeRoot: null, groups: [] })
    return { kind: 'detached', removed }
  }
  fs.rmSync(ctx.receipt, { force: true })
  return { kind: 'external', removed }
}

module.exports = { attachView, inspectView, detachView, runtimeDirectory, sameRuntimeVolume }
