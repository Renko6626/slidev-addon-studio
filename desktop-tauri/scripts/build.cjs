const path = require('node:path')
const fs = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const { prepareResources } = require('./prepare.cjs')
const { readDesktopRelease, readBundledDesktopRelease } = require('../../desktop/client-release.cjs')
const { readBundledStudio } = require('../../desktop/studio-packages.cjs')
const root = path.resolve(__dirname, '..')

async function build() {
  const releaseInfo = readDesktopRelease(path.resolve(root, '..'), 'tauri')
  const { desktopVersion: version, studioVersion } = releaseInfo
  const config = require('../src-tauri/tauri.conf.json')
  if (config.version !== version) throw new Error('Tauri 配置与客户端版本不一致。')
  if (!process.argv.includes('--prepared')) await prepareResources()
  const studio = path.join(root, 'resources/studio-resources')
  const bundled = readBundledDesktopRelease(studio)
  if (bundled.desktopVersion !== version || bundled.studioVersion !== studioVersion || (await readBundledStudio(studio)).version !== studioVersion)
    throw new Error('随包资源版本不匹配，请重新准备资源。')
  execFileSync('/data/sunyunbo/bin/tauri-env', [
    'win', 'pnpm', 'tauri', 'build', '--runner', 'cargo-xwin',
    '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis',
  ], { cwd: root, stdio: 'inherit' })
  const release = path.join(root, 'src-tauri/target/x86_64-pc-windows-msvc/release')
  const out = path.join(root, 'out')
  await fs.mkdir(out, { recursive: true })
  const exe = path.join(release, 'Slidev Studio.exe')
  const installer = path.join(release, 'bundle/nsis', `${config.productName}_${version}_x64-setup.exe`)
  await fs.access(installer)
  await fs.copyFile(exe, path.join(out, 'Slidev Studio.exe'))
  await fs.copyFile(installer, path.join(out, `Slidev-Studio-Tauri-${version}-x64-setup.exe`))
  execFileSync('python3', [path.join(__dirname, 'portable.py'), exe, path.join(root, 'resources'), path.join(out, `Slidev-Studio-Tauri-${version}-win32-x64-online.zip`)], { stdio: 'inherit' })
}
build().catch(error => { console.error(error); process.exitCode = 1 })
