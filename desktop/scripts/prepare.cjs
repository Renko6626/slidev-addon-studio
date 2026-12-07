const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const os = require('node:os')
const { execFile, execFileSync } = require('node:child_process')
const { promisify } = require('node:util')
const root = path.resolve(__dirname, '../..')
const desktop = path.join(root, 'desktop')
const JSZip = require('jszip')
const { prepareOffline } = require('./prepare-offline.cjs')
const { MINISERVE, digest, readPlayback } = require('../playback.cjs')
const { readDesktopRelease } = require('../client-release.cjs')
const { STUDIO_PACKAGE, packageIntegrity, compareStudioVersions, createStudioPackageSource } = require('../studio-packages.cjs')
const VERSION = '24.23.0'
const basename = `node-v${VERSION}-win-x64`
const upstream = `https://nodejs.org/dist/v${VERSION}`
const sha256 = data => createHash('sha256').update(data).digest('hex')

function verifyChecksum(bytes, sums, filename) {
  const expected = sums.split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(parts => parts[1] === filename)?.[0]
  if (!/^[a-f0-9]{64}$/.test(expected || '') || sha256(bytes) !== expected)
    throw new Error(`官方 Node 校验失败：${filename}`)
}

async function cachedDownload(cache, filename, localName = filename) {
  const destination = path.join(cache, localName)
  await fs.mkdir(cache, { recursive: true })
  try { return await fs.readFile(destination) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  const temporary = destination + '.partial'
  try {
    await promisify(execFile)('curl', ['--fail', '--location', '--connect-timeout', '15', '--max-time', '300', `${upstream}/${filename}`, '-o', temporary])
    await fs.rename(temporary, destination)
    return await fs.readFile(destination)
  }
  finally { await fs.rm(temporary, { force: true }) }
}

async function prepareNode(cache, directory) {
  const sums = (await cachedDownload(cache, 'SHASUMS256.txt', `SHASUMS256-v${VERSION}.txt`)).toString('utf8')
  const archive = await cachedDownload(cache, `${basename}.zip`)
  verifyChecksum(archive, sums, `${basename}.zip`)
  const zip = await JSZip.loadAsync(archive)
  const executable = await zip.file(`${basename}/node.exe`).async('nodebuffer')
  verifyChecksum(executable, sums, 'win-x64/node.exe')
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, 'node.exe'), executable)
  await fs.writeFile(path.join(directory, 'LICENSE'), await zip.file(`${basename}/LICENSE`).async('nodebuffer'))
}

async function copyDependencies(destination) {
  const copied = new Set()
  async function copy(name, from) {
    const manifestPath = require.resolve(`${name}/package.json`, { paths: [from] })
    if (copied.has(manifestPath)) return
    copied.add(manifestPath)
    const source = path.dirname(manifestPath)
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    await fs.cp(source, path.join(destination, name), { recursive: true, dereference: true, filter: file => path.basename(file) !== 'node_modules' })
    for (const dependency of Object.keys(manifest.dependencies ?? {})) await copy(dependency, source)
  }
  await copy('jszip', desktop)
}

const templates = path.join(__dirname, '../playback')

async function preparePlayback({ resources, asset = MINISERVE, fetchImpl = fetch }) {
  const directory = path.join(resources, 'playback')
  const executable = path.join(directory, 'miniserve.exe')
  const cached = await fs.readFile(executable).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!cached || digest(cached) !== asset.sha256) {
    const response = await fetchImpl(asset.url)
    if (!response.ok) throw new Error(`无法取得网页播放资源（HTTP ${response.status}）。`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (digest(bytes) !== asset.sha256) throw new Error('下载的网页播放资源校验失败。')
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(executable, bytes)
  }
  for (const name of ['start.cmd', 'README.txt', 'miniserve-LICENSE.txt'])
    await fs.copyFile(path.join(templates, name), path.join(directory, name))
  return readPlayback(resources, asset)
}

async function writeStudioPackageInfo(resources, { name, version }) {
  if (name !== STUDIO_PACKAGE) throw new Error('Studio 包名称不匹配。')
  compareStudioVersions(version, version)
  const integrity = packageIntegrity(await fs.readFile(path.join(resources, 'slidev-addon-studio.tgz')))
  await fs.writeFile(path.join(resources, 'studio-package.json'), `${JSON.stringify({ name, version, integrity }, null, 2)}\n`)
}

async function prepare({ source = 'workspace', root = path.resolve(__dirname, '../..'), resources = path.join(root, 'desktop/resources/studio-resources'), registryUrl, fetchImpl, playbackAsset, offline = false } = {}) {
  const desktop = path.join(root, 'desktop')
  const pnpm = path.join(desktop, 'node_modules/pnpm/bin/pnpm.cjs')
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
  if (manifest.name !== STUDIO_PACKAGE) throw new Error('Studio 包名称不匹配。')
  compareStudioVersions(manifest.version, manifest.version)
  const desktopRelease = readDesktopRelease(root)
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-prepare-'))
  try {
    let archive
    if (source === 'published') {
      const packages = createStudioPackageSource({ resources, userData: temporary, registryUrl, fetchImpl })
      archive = (await packages.acquire(await packages.check(manifest.version))).archive
    }
    else if (source === 'workspace') {
      execFileSync(process.execPath, [pnpm, '--config.manage-package-manager-versions=false', 'pack', '--pack-destination', temporary], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
      const archives = (await fs.readdir(temporary)).filter(name => name.endsWith('.tgz'))
      if (archives.length !== 1) throw new Error('未能唯一确定当前 Studio addon 包。')
      archive = path.join(temporary, archives[0])
    }
    else throw new Error('未知的 Studio 包来源。')
    await fs.mkdir(resources, { recursive: true })
    await fs.copyFile(archive, path.join(resources, 'slidev-addon-studio.tgz'))
    await writeStudioPackageInfo(resources, manifest)
    await fs.writeFile(path.join(resources, 'desktop-release.json'), `${JSON.stringify(desktopRelease, null, 2)}\n`)
    await fs.rm(path.join(resources, 'template'), { recursive: true, force: true })
    await fs.cp(path.join(desktop, 'template'), path.join(resources, 'template'), { recursive: true })
    await preparePlayback({ resources, asset: playbackAsset, fetchImpl })
    console.log(`已准备 Studio ${manifest.version}（${source === 'published' ? 'npm 发布包' : '开发源码'}）和标准工程模板。`)
    if (offline) await prepareOffline({ resources, pnpm })
    else await fs.rm(path.join(resources, 'offline'), { recursive: true, force: true })
  }
  finally { await fs.rm(temporary, { recursive: true, force: true }) }
}

async function prepareResources({ node = true, source = 'published', resources = path.join(__dirname, '../resources'), cache = path.join(__dirname, '../cache'), fetchImpl } = {}) {
  await fs.mkdir(resources, { recursive: true })
  const studio = path.join(resources, 'studio-resources')
  await prepare({ root, source, resources: studio, fetchImpl })
  await fs.cp(path.join(__dirname, '../helper'), path.join(resources, 'helper'), { recursive: true })
  await fs.mkdir(path.join(resources, 'desktop'), { recursive: true })
  for (const file of await fs.readdir(desktop)) {
    if (/\.cjs$/.test(file))
      await fs.copyFile(path.join(desktop, file), path.join(resources, 'desktop', file))
  }
  await fs.mkdir(path.join(resources, 'desktop/playback'), { recursive: true })
  await fs.copyFile(path.join(desktop, 'playback/miniserve.json'), path.join(resources, 'desktop/playback/miniserve.json'))
  await copyDependencies(path.join(resources, 'node_modules'))
  const pnpm = path.join(desktop, 'node_modules/pnpm')
  if (JSON.parse(await fs.readFile(path.join(pnpm, 'package.json'), 'utf8')).version !== '10.33.0') throw new Error('需要 pnpm 10.33.0')
  await fs.cp(pnpm, path.join(resources, 'pnpm'), { recursive: true, dereference: true })
  if (node) await prepareNode(cache, path.join(resources, 'node'))
  return resources
}

module.exports = { preparePlayback, readPlayback, prepare, writeStudioPackageInfo, prepareResources, prepareNode, verifyChecksum, VERSION }
async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--runtime-pack') {
    if (!args[1]) throw new Error('用法：node scripts/prepare.cjs --runtime-pack <新输出目录>')
    const resources = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-runtime-pack-'))
    try {
      await prepare({ source: 'published', resources, offline: true })
      await require('./runtime-pack.cjs').exportRuntimePack(resources, args[1], 'win32', 'x64')
    }
    finally { await fs.rm(resources, { recursive: true, force: true }) }
  }
  else {
    const dev = args.includes('--dev')
    await prepareResources({ node: !dev, source: dev ? 'workspace' : 'published' })
  }
}
if (require.main === module) main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
