import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { nodeInvocation, nodeEnvironment, createRuntime } = require('../desktop/runtime.cjs')
const { attachView } = require('../desktop/runtime-view.cjs')
const roots: string[] = []
const runtimes: ReturnType<typeof createRuntime>[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(runtimes.splice(0).map(runtime => runtime.stop()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('accepts a healthy editor whose initial HTML response takes more than one second', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-slow-start-'))
  roots.push(root)
  const bin = join(root, 'node_modules/@slidev/cli/bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'slidev.mjs'), `import http from 'node:http'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
http.createServer((_req, res) => setTimeout(() => {
  res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>Ready</html>')
}, 1300)).listen(port, '127.0.0.1')`)
  const runtime = createRuntime({ executable: process.execPath, pnpm: '', userData: join(root, 'data') })
  runtimes.push(runtime)
  let timer: ReturnType<typeof setTimeout>
  try {
    const origin = await Promise.race([
      runtime.start({ root, entry: join(root, 'slides.md') }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Healthy slow editor was not accepted')), 4500) }),
    ])
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
  }
  finally { clearTimeout(timer!) }
}, 10000)

it('reports editor process errors immediately instead of waiting for startup timeout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-failed-start-'))
  roots.push(root)
  const runtime = createRuntime({ executable: join(root, 'missing-node'), pnpm: '', userData: join(root, 'data') })
  runtimes.push(runtime)
  let timer: ReturnType<typeof setTimeout>
  try {
    await expect(Promise.race([
      runtime.start({ root, entry: join(root, 'slides.md') }),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Spawn failure was not reported')), 1500) }),
    ])).rejects.toThrow('ENOENT')
  }
  finally { clearTimeout(timer!) }
})

it('creates a Windows node command bridge to the application exe without shipping another runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-node-bridge-'))
  roots.push(root)
  const executable = 'C:\\Program Files\\Studio\\Studio.exe'
  const env = await nodeEnvironment(executable, root, 'win32', { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows' })
  const bridge = await readFile(join(root, 'runtime-bin/node.cmd'), 'utf8')
  expect(bridge).toContain('"C:\\Program Files\\Studio\\Studio.exe" %*')
  expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
  expect(env.PATH).toBe(join(root, 'runtime-bin') + ';C:\\Windows\\System32')
  expect(env.SystemRoot).toBe('C:\\Windows')
})

it('reports complete dependency output lines while retaining stdout and stderr in the project log', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-install-progress-'))
  roots.push(root)
  const project = join(root, 'project'), pnpm = join(root, 'pnpm.cjs')
  await mkdir(project)
  await writeFile(pnpm, `process.stdout.write('Progress: resolved 12, reused 3, down');
setTimeout(() => {
  process.stdout.write('loaded 5, added 2\\n');
  process.stderr.write('Preparing packages\\n');
}, 20)`)
  const updates: { message: string, detail?: string }[] = []
  const runtime = createRuntime({ executable: process.execPath, pnpm, userData: join(root, 'data'), onStatus: (update: any) => updates.push(update) })
  await runtime.install({ root: project })
  expect(updates.some(update => update.detail === '已解析 12 个包，复用 3，下载 5，安装 2')).toBe(true)
  expect(updates.some(update => update.detail === 'Preparing packages')).toBe(true)
  const log = await readFile(runtime.logPath, 'utf8')
  expect(log).toContain('Progress: resolved 12, reused 3, downloaded 5, added 2')
  expect(log).toContain('Preparing packages')
})

it('keeps the offline lock and scripts disabled while letting pnpm share same-volume package files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-offline-install-'))
  roots.push(root)
  const project = join(root, 'project'), pnpm = join(root, 'pnpm.cjs'), storeDir = join(root, 'store')
  await mkdir(project)
  await mkdir(storeDir)
  await writeFile(pnpm, 'console.log(JSON.stringify(process.argv.slice(2)))')
  const runtime = createRuntime({ executable: process.execPath, pnpm, userData: join(root, 'data') })
  await runtime.install({ root: project }, { storeDir, offline: true })
  const log = await readFile(runtime.logPath, 'utf8')
  expect(log).toContain('"install","--offline","--frozen-lockfile","--ignore-scripts"')
  expect(log).toContain(JSON.stringify(storeDir))
  expect(log).not.toContain('package-import-method=copy')
  expect(log).not.toContain('"store","path"')
})


it('uses an explicit Windows Node directory and removes inherited Electron and stale shim environment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-native-node-env-'))
  roots.push(root)
  const nodeExecutable = 'C:\\Program Files\\Node.js\\node.exe'
  const invocation = await nodeInvocation({ nodeExecutable, executable: 'C:\\Studio\\Studio.exe', userData: root }, 'win32', {
    Path: `C:\\Program Files\\Node.js;${join(root, 'runtime-bin')};C:\\Windows\\System32`,
    electron_run_as_node: '1',
    Npm_Node_ExecPath: 'C:\\Studio\\Studio.exe',
  })
  expect(invocation.executable).toBe(nodeExecutable)
  expect(invocation.env).toMatchObject({ PATH: 'C:\\Program Files\\Node.js;C:\\Windows\\System32', NODE: nodeExecutable, npm_node_execpath: nodeExecutable })
  expect(Object.keys(invocation.env).map(key => key.toLowerCase())).not.toContain('electron_run_as_node')
  await expect(readFile(join(root, 'runtime-bin/node.cmd'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('runs the real Node executable for dependency installation and editor startup, without a shim', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-real-node-'))
  roots.push(root)
  const project = join(root, 'project'), pnpm = join(root, 'pnpm.cjs'), userData = join(root, 'data')
  const bin = join(project, 'node_modules/@slidev/cli/bin')
  await mkdir(bin, { recursive: true })
  await writeFile(pnpm, `const { execFileSync } = require('node:child_process')
const result = { binary: process.execPath, electron: process.env.ELECTRON_RUN_AS_NODE || null, node: process.env.NODE, npm: process.env.npm_node_execpath, nested: execFileSync('node', ['-p', 'process.execPath'], {encoding:'utf8'}).trim(), firstPath: process.env.PATH.split(require('node:path').delimiter)[0] }
console.log('native-invocation:' + JSON.stringify(result))`)
  await writeFile(join(bin, 'slidev.mjs'), `import http from 'node:http'
const port = Number(process.argv[process.argv.indexOf('--port') + 1])
if (process.env.ELECTRON_RUN_AS_NODE) throw Error('inherited Electron mode')
http.createServer((_req,res) => { res.writeHead(200, {'Content-Type':'text/html'}); res.end('<html>Native Node</html>') }).listen(port,'127.0.0.1')`)
  vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
  vi.stubEnv('PATH', [join(userData, 'runtime-bin'), process.env.PATH].join(delimiter))
  const runtime = createRuntime({ executable: join(root, 'missing-electron'), nodeExecutable: process.execPath, pnpm, userData })
  runtimes.push(runtime)
  await runtime.install({ root: project })
  const log = await readFile(runtime.logPath, 'utf8')
  const detail = JSON.parse(log.match(/native-invocation:(.*)/)![1])
  expect(detail).toEqual({ binary: process.execPath, electron: null, node: process.execPath, npm: process.execPath, nested: process.execPath, firstPath: dirname(process.execPath) })
  const origin = await runtime.start({ root: project, entry: join(project, 'slides.md') })
  expect(await fetch(origin).then(response => response.text())).toBe('<html>Native Node</html>')
  await expect(readFile(join(userData, 'runtime-bin/node'))).rejects.toMatchObject({ code: 'ENOENT' })
})


it('keeps a user-installed pnpm environment instead of forcing bundled store relocation or purge', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-existing-modules-'))
  roots.push(root)
  const project = join(root, 'project'), pnpm = join(root, 'pnpm.cjs')
  await mkdir(join(project, 'node_modules'), { recursive: true })
  const modules = join(project, 'node_modules/.modules.yaml')
  await writeFile(modules, 'storeDir: custom-store')
  await writeFile(pnpm, 'console.log(JSON.stringify(process.argv.slice(2)))')
  const runtime = createRuntime({ nodeExecutable: process.execPath, pnpm, userData: join(root, 'data') })
  runtimes.push(runtime)
  await runtime.install({ root: project }, { storeDir: join(root, 'bundled-store'), offline: true })
  const log = await readFile(runtime.logPath, 'utf8')
  expect(log).toContain('"install","--prefer-offline"')
  expect(log).not.toContain('--store-dir')
  expect(log).not.toContain('confirm-modules-purge')
  expect(await readFile(modules, 'utf8')).toBe('storeDir: custom-store')
})

it('refuses a private install through a user-owned node_modules link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-linked-modules-'))
  roots.push(root)
  const project = join(root, 'project'), target = join(root, 'external-modules'), pnpm = join(root, 'pnpm.cjs')
  await mkdir(project)
  await mkdir(target)
  await writeFile(join(target, '.modules.yaml'), 'external environment')
  await symlink(target, join(project, 'node_modules'), 'junction')
  await writeFile(pnpm, 'throw Error("unexpected private install")')
  const runtime = createRuntime({ nodeExecutable: process.execPath, pnpm, userData: join(root, 'data') })
  runtimes.push(runtime)
  await expect(runtime.install({ root: project })).rejects.toThrow('node_modules')
  expect(await readFile(join(target, '.modules.yaml'), 'utf8')).toBe('external environment')
  expect(runtime.logPath).toBe('')
})

it('prepares private custom dependencies with a reconciled lock and queries the actual toolchain only once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-private-prepare-'))
  roots.push(root)
  const project = join(root, 'project'), pnpm = join(root, 'pnpm.cjs')
  const resources = join(root, 'resources')
  await mkdir(project)
  await mkdir(resources)
  const manifest = { private: true, devDependencies: { '@slidev/cli': '52.19.0', 'custom-package': '1.0.0' } }
  const entry = join(project, 'slides.md')
  await writeFile(entry, '# Test')
  await writeFile(join(project, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(project, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0')
  const calls = join(project, 'pnpm-calls.log')
  await writeFile(pnpm, `const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n')
if (args.includes('--version')) console.log('10.33.0')
else console.log('prepared private dependencies')`)
  const runtime = createRuntime({ executable: join(root, 'missing-electron'), nodeExecutable: process.execPath, pnpm, userData: join(root, 'data') })
  runtimes.push(runtime)
  const selected = { root: project, entry, manifest: {} }
  expect(await runtime.prepare(selected, resources)).toEqual({ mode: 'private', installed: true })
  expect(selected.manifest).toEqual(manifest)
  expect(await runtime.prepare(selected, resources, { changed: true })).toEqual({ mode: 'private', installed: true })
  const invocations = (await readFile(calls, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  expect(invocations.filter(args => args.includes('--version'))).toHaveLength(1)
  expect(invocations.filter(args => args.includes('install'))).toHaveLength(2)
  expect(invocations.filter(args => args.includes('install')).every(args => args.includes('--no-frozen-lockfile') && !args.includes('--frozen-lockfile'))).toBe(true)
})


it('rebuilds detached packages privately even when an external pnpm operation already installed its own CLI', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-mixed-view-'))
  roots.push(root)
  const project = join(root, 'project'), shared = join(root, 'shared'), pnpm = join(root, 'pnpm.cjs')
  const userData = join(root, 'data'), resources = join(root, 'resources')
  const sharedCLI = join(shared, 'node_modules/@slidev/cli')
  const sharedTheme = join(shared, 'node_modules/theme-package')
  await mkdir(join(sharedCLI, 'bin'), { recursive: true })
  await mkdir(sharedTheme, { recursive: true })
  await mkdir(project)
  await mkdir(resources)
  await writeFile(join(sharedCLI, 'package.json'), JSON.stringify({ name: '@slidev/cli', version: '1.0.0' }))
  await writeFile(join(sharedCLI, 'bin/slidev.mjs'), 'shared CLI')
  await writeFile(join(sharedTheme, 'package.json'), JSON.stringify({ name: 'theme-package', version: '1.0.0' }))
  const entry = join(project, 'slides.md')
  await writeFile(entry, '# Mixed')
  const manifest = { private: true, devDependencies: { '@slidev/cli': '1.0.0', 'theme-package': '1.0.0', 'new-package': '1.0.0' } }
  await writeFile(join(project, 'package.json'), JSON.stringify(manifest))
  expect((await attachView(project, shared, userData)).kind).toBe('managed')
  const privateCLI = join(project, 'node_modules/@slidev/cli')
  await unlink(privateCLI)
  await mkdir(join(privateCLI, 'bin'), { recursive: true })
  await writeFile(join(privateCLI, 'bin/slidev.mjs'), 'private CLI')
  await writeFile(join(project, 'node_modules/.modules.yaml'), 'private store metadata')
  await writeFile(pnpm, `if(process.argv.includes('--version')) console.log('10.33.0')
else {
  const fs = require('node:fs')
  fs.mkdirSync('node_modules/theme-package', {recursive:true})
  fs.writeFileSync('node_modules/theme-package/package.json', 'private theme')
  console.log(JSON.stringify(process.argv.slice(2)))
}`)
  const runtime = createRuntime({ nodeExecutable: process.execPath, pnpm, userData })
  runtimes.push(runtime)
  expect(await runtime.prepare({ root: project, entry, manifest }, resources)).toEqual({ mode: 'private', installed: true })
  expect(await readFile(join(privateCLI, 'bin/slidev.mjs'), 'utf8')).toBe('private CLI')
  expect(await readFile(join(project, 'node_modules/theme-package/package.json'), 'utf8')).toBe('private theme')
  expect(await readFile(join(sharedCLI, 'bin/slidev.mjs'), 'utf8')).toBe('shared CLI')
  expect(JSON.parse(await readFile(join(sharedTheme, 'package.json'), 'utf8')).name).toBe('theme-package')
  expect(await readFile(runtime.logPath, 'utf8')).toContain('--no-frozen-lockfile')
})
