const path = require('node:path')
const fs = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const { prepareResources } = require('./prepare.cjs')
const root = path.resolve(__dirname, '..')

async function build() {
  if (!process.argv.includes('--prepared')) await prepareResources()
  execFileSync('/data/sunyunbo/bin/tauri-env', [
    'win', 'pnpm', 'tauri', 'build', '--runner', 'cargo-xwin',
    '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis',
  ], { cwd: root, stdio: 'inherit' })
  const release = path.join(root, 'src-tauri/target/x86_64-pc-windows-msvc/release')
  const out = path.join(root, 'out')
  await fs.mkdir(out, { recursive: true })
  const version = require('../package.json').version
  const exe = path.join(release, 'Slidev Studio.exe')
  const installer = (await fs.readdir(path.join(release, 'bundle/nsis'))).find(name => name.endsWith('_x64-setup.exe') && name.includes(version))
  if (!installer) throw new Error('没有找到 NSIS 安装包')
  await fs.copyFile(exe, path.join(out, 'Slidev Studio.exe'))
  await fs.copyFile(path.join(release, 'bundle/nsis', installer), path.join(out, `Slidev-Studio-Tauri-${version}-x64-setup.exe`))
  execFileSync('python3', [path.join(__dirname, 'portable.py'), exe, path.join(root, 'resources'), path.join(out, `Slidev-Studio-Tauri-${version}-win32-x64-online.zip`)], { stdio: 'inherit' })
}
build().catch(error => { console.error(error); process.exitCode = 1 })
