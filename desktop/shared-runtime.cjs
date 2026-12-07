// The install lives at its final path: Windows pnpm junctions are absolute.
// Project files only receive a normal pnpm lockfile, never a machine path.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { standardManifest, matchesStandardManifest, standardProjectConfig, offlineDirectory } = require('./projects.cjs')
const { packageIntegrity, readBundledStudio, STUDIO_PACKAGE } = require('./studio-packages.cjs')
const { runtimePackStore } = require('./dependency-store.cjs')
const { inspectView, attachView, runtimeDirectory, sameRuntimeVolume } = require('./runtime-view.cjs')

const workspace = 'packages:\n  - .\n'
const installOptions = ['--ignore-scripts', '--config.enable-global-virtual-store=false', '--config.node-linker=isolated', '--config.package-import-method=clone-or-copy', '--reporter=append-only']

async function optional(file) {
  try { return await fs.readFile(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null }
}

function digest(value) { return createHash('sha256').update(value).digest('hex') }

function baselineFamily({ platform, arch, nodeVersion, pnpmVersion }, manifest, integrity) {
  return digest(JSON.stringify([platform, arch, nodeVersion, pnpmVersion,
    Object.entries(manifest.devDependencies).sort(([a], [b]) => a.localeCompare(b)), integrity]))
}

function baselineId(family, lock) { return digest(family + ':' + digest(lock)) }

async function writeManifest(directory, manifest, archive, bytes) {
  await fs.mkdir(path.join(directory, 'vendor'), { recursive: true })
  await fs.writeFile(path.join(directory, archive), bytes)
  await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await fs.writeFile(path.join(directory, 'pnpm-workspace.yaml'), workspace)
}

async function resolveLock(directory, manifest, archive, bytes, runPnpm) {
  const temporary = await fs.mkdtemp(path.join(directory, '.resolve-'))
  try {
    await writeManifest(temporary, manifest, archive, bytes)
    await runPnpm(temporary, ['install', '--lockfile-only', ...installOptions])
    return await fs.readFile(path.join(temporary, 'pnpm-lock.yaml'))
  }
  finally { await fs.rm(temporary, { recursive: true, force: true }) }
}

// Only a shipped/cached addon may seed a new shared installation. An existing
// runtime also authenticates its own archive, so an old project stays portable.
async function trustedArchive(resources, runtimePack, userData, version, integrity) {
  for (const root of new Set([runtimePack, resources].filter(Boolean))) {
    if (!await optional(path.join(root, 'studio-package.json'))) continue
    const bundled = await readBundledStudio(root)
    if (bundled.version === version && bundled.integrity === integrity) return true
  }
  const cached = await optional(path.join(userData, 'studio-packages', `slidev-addon-studio-${version}.tgz`))
  return cached !== null && packageIntegrity(cached) === integrity
}

async function matchingPack(resources, runtimePack, toolchain, manifest, integrity) {
  const directory = offlineDirectory(resources, { ...toolchain, runtimePack })
  if (!directory) return null
  const packed = await optional(path.join(directory, 'package.json'))
  if (!packed || !matchesStandardManifest(JSON.parse(packed), manifest)) return null
  if ((await readBundledStudio(runtimePack ?? resources)).integrity !== integrity) return null
  const lock = await fs.readFile(path.join(directory, 'pnpm-lock.yaml'))
  return { lock, store: await runtimePackStore(directory) }
}

async function prepareSharedRuntime(project, resources, { userData, toolchain, runtimePack, runPnpm, changed, importLock, signal, onFallback }) {
  const view = await inspectView(project.root, userData)
  if (view.kind === 'external' || importLock || !await standardProjectConfig(project.root)) return null
  const dep = project.manifest.devDependencies?.['slidev-addon-studio']
  const version = typeof dep === 'string' && dep.match(/^file:vendor\/slidev-addon-studio-(\d+\.\d+\.\d+)\.tgz$/)?.[1]
  if (!version || !project.manifest.slidev?.addons?.includes('slidev-addon-studio')) return null
  const manifest = standardManifest(version)
  const standard = matchesStandardManifest(project.manifest, manifest)
  if (project.manifest.packageManager !== 'pnpm@' + toolchain.pnpmVersion) return null

  const archive = dep.slice(5)
  const bytes = await optional(path.join(project.root, archive))
  if (!bytes) return null
  const integrity = packageIntegrity(bytes)
  const directory = runtimeDirectory(project.root, userData)
  const family = baselineFamily(toolchain, project.manifest, integrity)
  const lockPath = path.join(project.root, 'pnpm-lock.yaml')
  const original = await optional(lockPath)
  // The dependency versions are platform/architecture specific, not
  // drive-specific. Reuse the central lock index across drives.
  const defaultLock = path.join(userData, 'runtimes', 'locks', family + '.yaml')
  if (!standard && !original) return null
  try {
    let pack
    const known = await optional(defaultLock)
    let lock = original
    // An explicit addon upgrade can replace an untouched old managed lock.
    // A hand-edited lock, even with identical top-level specifiers, stays private.
    if (standard && changed && original && view.kind === 'managed') {
      const previous = await optional(path.join(view.runtimeRoot, 'pnpm-lock.yaml'))
      if (previous?.equals(original)) lock = null
    }
    if (!lock) {
      pack = await matchingPack(resources, runtimePack, toolchain, manifest, integrity)
      lock = pack?.lock ?? known
    }
    await fs.mkdir(directory, { recursive: true })
    if (!sameRuntimeVolume(project.root, await fs.realpath(directory)))
      throw new Error('共享运行时目录实际位于其他盘符。')
    if (!lock) {
      if (!await trustedArchive(resources, runtimePack, userData, version, integrity)) return null
      lock = await resolveLock(directory, manifest, archive, bytes, runPnpm)
    }
    const id = baselineId(family, lock)
    const root = path.join(directory, id)
    const ready = path.join(root, '.studio-ready')
    let installedManifest = manifest
    const reused = (await optional(ready))?.toString() === id
    if (reused) {
      // A newer desktop may ship a different standard dependency list.
      installedManifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
      if (!matchesStandardManifest(project.manifest, installedManifest)) return null
    }
    else {
      if (!standard) return null
      if (pack === undefined) pack = await matchingPack(resources, runtimePack, toolchain, manifest, integrity)
      if (original?.equals(lock) && !known?.equals(lock) && !pack?.lock.equals(lock)) return null
      if (!await trustedArchive(resources, runtimePack, userData, version, integrity)) return null
      // mkdir elects one installer across helper processes. Never overwrite
      // or delete another process's partially prepared runtime.
      await fs.mkdir(root)
      try {
        await writeManifest(root, manifest, archive, bytes)
        await fs.writeFile(path.join(root, 'pnpm-lock.yaml'), lock)
        const offline = pack?.lock.equals(lock) ? ['--offline', '--store-dir', pack.store] : ['--prefer-offline']
        await runPnpm(root, ['install', '--frozen-lockfile', ...offline, ...installOptions])
        signal?.throwIfAborted()
        await fs.access(path.join(root, 'node_modules/@slidev/cli/bin/slidev.mjs'))
        const addon = JSON.parse(await fs.readFile(path.join(root, 'node_modules/slidev-addon-studio/package.json'), 'utf8'))
        if (addon.name !== STUDIO_PACKAGE || addon.version !== version)
          throw new Error('共享运行时安装的 Studio 与工程基线不一致。')
        await fs.writeFile(ready, id)
      }
      catch (error) {
        await fs.rm(root, { recursive: true, force: true })
        throw error
      }
    }

    await fs.mkdir(path.dirname(defaultLock), { recursive: true })
    if (!known) {
      try { await fs.copyFile(path.join(root, 'pnpm-lock.yaml'), defaultLock, fs.constants.COPYFILE_EXCL) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    signal?.throwIfAborted()
    // Re-read author-owned inputs after a potentially long cold installation.
    const current = JSON.parse(await fs.readFile(path.join(project.root, 'package.json'), 'utf8'))
    const currentLock = await optional(lockPath)
    if (!matchesStandardManifest(current, installedManifest) || !await standardProjectConfig(project.root)
      || (original ? !currentLock?.equals(original) : currentLock !== null)
      || !(await fs.readFile(path.join(project.root, archive))).equals(bytes)) return null

    const attached = await attachView(project.root, root, userData)
    if (attached.kind !== 'managed') return null
    if (!original) await fs.copyFile(path.join(root, 'pnpm-lock.yaml'), lockPath, fs.constants.COPYFILE_EXCL)
    else if (!original.equals(lock)) {
      const temp = lockPath + '.' + randomUUID()
      try {
        await fs.writeFile(temp, lock, { flag: 'wx' })
        if (!(await fs.readFile(lockPath)).equals(original)) return null
        await fs.rename(temp, lockPath)
      }
      finally { await fs.rm(temp, { force: true }) }
    }
    return { mode: 'shared', baselineId: id, runtimeRoot: root, reused }
  }
  catch (error) {
    signal?.throwIfAborted()
    onFallback?.(error.message)
    return null
  }
}

module.exports = { prepareSharedRuntime, baselineFamily, baselineId }
