const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const root = path.resolve(__dirname, '../..')
const desktop = path.join(root, 'desktop')
const JSZip = require(path.join(desktop, 'node_modules/jszip'))
const { prepare } = require(path.join(desktop, 'scripts/prepare.cjs'))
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

async function prepareResources({ node = true, resources = path.join(__dirname, '../resources'), cache = path.join(__dirname, '../cache'), fetchImpl } = {}) {
  await fs.mkdir(resources, { recursive: true })
  const studio = path.join(resources, 'studio-resources')
  await fs.mkdir(path.join(studio, 'playback'), { recursive: true })
  // Reuse the verified existing playback download when present. prepare() checks its SHA256.
  await fs.copyFile(path.join(desktop, 'studio-resources/playback/miniserve.exe'), path.join(studio, 'playback/miniserve.exe')).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  await prepare({ root, source: 'published', variant: 'tauri', resources: studio, fetchImpl })
  await fs.cp(path.join(__dirname, '../helper'), path.join(resources, 'helper'), { recursive: true })
  await fs.mkdir(path.join(resources, 'desktop'), { recursive: true })
  for (const file of await fs.readdir(desktop)) {
    if (/\.cjs$/.test(file) && !['main.cjs', 'preload.cjs', 'forge.config.cjs'].includes(file))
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

module.exports = { prepareResources, prepareNode, verifyChecksum, VERSION }
if (require.main === module) prepareResources({ node: !process.argv.includes('--dev') }).catch(error => {
  console.error(error)
  process.exitCode = 1
})
