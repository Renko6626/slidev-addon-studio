const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const net = require('node:net')
const readline = require('node:readline')
const { spawn, execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { selectDependencyStore } = require('./dependency-store.cjs')
const { dependencyPreparation } = require('./projects.cjs')

const pnpmOptions = ['--config.manage-package-manager-versions=false', '--config.package-manager-strict=false']

async function nodeInvocation({ executable, nodeExecutable, userData }, platform = process.platform, inherited = process.env) {
  const native = nodeExecutable != null
  const binary = nodeExecutable ?? executable
  const shim = path.join(userData, 'runtime-bin')
  const platformPath = platform === 'win32' ? path.win32 : path.posix
  if (native && (typeof binary !== 'string' || !platformPath.isAbsolute(binary)))
    throw new Error('nodeExecutable 必须是 Node.js 可执行文件的绝对路径。')
  const directory = native ? platformPath.dirname(binary) : shim
  if (!native) {
    await fsp.mkdir(shim, { recursive: true })
    if (platform === 'win32')
      await fsp.writeFile(path.join(shim, 'node.cmd'), `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${binary.replaceAll('%', '%%')}" %*\r\n`)
    else {
      const quoted = `'${binary.replaceAll("'", "'\\''")}'`
      await fsp.writeFile(path.join(shim, 'node'), `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quoted} "$@"\n`, { mode: 0o755 })
    }
  }
  const inheritedPath = inherited.PATH ?? Object.entries(inherited).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? ''
  const env = { ...inherited }
  for (const key of Object.keys(env)) {
    if (['path', 'electron_run_as_node', 'npm_node_execpath', 'node', 'node_env', 'corepack_enable_download_prompt', 'no_color'].includes(key.toLowerCase())) delete env[key]
  }
  const delimiter = platform === 'win32' ? ';' : ':'
  const normalize = value => {
    const normalized = platformPath.normalize(value).replace(/[\\/]+$/, '')
    return platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  const seen = new Set([normalize(directory)])
  if (native) seen.add(normalize(shim))
  const additional = inheritedPath.split(delimiter).filter(part => {
    if (!part || seen.has(normalize(part))) return false
    seen.add(normalize(part))
    return true
  })
  return {
    executable: binary,
    env: {
      ...env, PATH: [directory, ...additional].join(delimiter),
      ...(native ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
      npm_node_execpath: binary, NODE: binary,
      NODE_ENV: 'development', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', NO_COLOR: '1',
    },
  }
}

async function nodeEnvironment(executable, userData, platform = process.platform, inherited = process.env, nodeExecutable) {
  return (await nodeInvocation({ executable, nodeExecutable, userData }, platform, inherited)).env
}

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}

function createRuntime({ executable, nodeExecutable, pnpm, userData, onStatus = () => {} }) {
  const node = { executable, nodeExecutable, userData }
  let child = null
  let exit = Promise.resolve()
  let installation
  let toolchainPromise
  let logPath = ''
  const status = (message, detail = '') => onStatus({ message, detail, logPath })

  async function prepareLog() {
    await fsp.mkdir(path.join(userData, 'logs'), { recursive: true })
    logPath = path.join(userData, 'logs', 'current-project.log')
  }

  function inspectNodeModules(root) {
    const existing = fs.lstatSync(path.join(root, 'node_modules'), { throwIfNoEntry: false })
    if (existing && (existing.isSymbolicLink() || !existing.isDirectory()))
      throw new Error('工程的 node_modules 是链接或非目录。请先将其移除或迁移到工程自身，再准备私有依赖。')
    return existing
  }

  async function launch(args, root, onLine, invocation, signal, installing = false) {
    await prepareLog()
    const { executable, env } = invocation ?? await nodeInvocation(node)
    signal?.throwIfAborted()
    // The store selection can take time. Recheck immediately before pnpm
    // starts so a newly linked module directory cannot become its write target.
    if (installing) inspectNodeModules(root)
    const output = fs.createWriteStream(logPath, { flags: 'a' })
    output.write(`\n[${new Date().toISOString()}] ${JSON.stringify([executable, ...args])}\n工作目录：${root}\n`)
    const processChild = spawn(executable, args, {
      cwd: root, env, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child = processChild
    processChild.stdout.pipe(output, { end: false })
    processChild.stderr.pipe(output, { end: false })
    if (onLine) {
      for (const input of [processChild.stdout, processChild.stderr])
        readline.createInterface({ input, terminal: false, crlfDelay: Infinity }).on('line', onLine)
    }
    exit = new Promise((resolve, reject) => {
      processChild.once('error', error => { output.write(`${error.stack || error.message}\n`); reject(error) })
      processChild.once('close', (code, signal) => output.end(`\n进程结束：${code ?? signal}\n`, () => resolve(code)))
    })
    // A long-lived server is polled below, so handle its exit promise even if
    // startup fails before a caller awaits it.
    exit.catch(() => {})
    return processChild
  }

  async function runPnpm(project, args, message, invocation, signal, marker) {
    status(message)
    let missingOfflinePackage = false
    await launch([pnpm, ...pnpmOptions, ...args], project.root, line => {
      const detail = line.trim()
      if (!detail) return
      if (detail.includes('ERR_PNPM_NO_OFFLINE_TARBALL')) missingOfflinePackage = true
      const counts = detail.match(/Progress: resolved (\d+), reused (\d+), downloaded (\d+), added (\d+)/)
      status(message, counts ? `已解析 ${counts[1]} 个包，复用 ${counts[2]}，下载 ${counts[3]}，安装 ${counts[4]}` : detail)
    }, invocation, signal, true)
    const code = await exit
    child = null
    if (marker && missingOfflinePackage) {
      try {
        await fsp.rm(marker, { force: true })
        await fsp.appendFile(logPath, '目标卷缓存缺少离线依赖，已清除完成标记。重新打开工程会补齐缓存。\n')
      }
      catch (error) { await fsp.appendFile(logPath, `无法清除目标卷缓存的完成标记：${error.message}\n`) }
    }
    signal.throwIfAborted()
    if (code !== 0) throw new Error(`依赖准备未完成（退出码 ${code}）。请查看日志：${logPath}`)
  }

  async function privateModules(project, signal, detached) {
    signal.throwIfAborted()
    if (!detached) {
      const { detachView } = require('./runtime-view.cjs')
      await detachView(project.root, userData)
    }
    signal.throwIfAborted()
    return inspectNodeModules(project.root)
  }

  async function installDependencies(project, { changed = false, importLock = false, storeDir, offline = false, automatic = false }, signal, invocation, detached = false) {
    const existingModules = await privateModules(project, signal, detached)
    invocation ??= await nodeInvocation(node)
    signal.throwIfAborted()
    let storeArgs = []
    let marker
    // A regular project directory may already be associated with another
    // pnpm store. Do not silently relocate or purge the author's dependencies.
    if (existingModules && fs.existsSync(path.join(project.root, 'node_modules', '.modules.yaml'))) {
      if (storeDir || offline) status('保留工程现有依赖环境，使用私有安装。')
      storeDir = undefined
      offline = false
    }
    if (storeDir) {
      await prepareLog()
      await fsp.appendFile(logPath, `工程：${project.root}\n随附 store：${storeDir}\n`)
      let selection
      try {
        selection = await selectDependencyStore({
          projectRoot: project.root,
          storeDir,
          signal,
          queryStore: async () => {
            const { stdout } = await promisify(execFile)(invocation.executable, [pnpm, ...pnpmOptions, 'store', 'path'], {
              cwd: project.root, env: invocation.env, windowsHide: true, timeout: 15000, signal,
            })
            return stdout.trim().split(/\r?\n/).at(-1)?.trim()
          },
          onPrepare: target => status('正在准备目标卷的离线依赖缓存。', target),
        })
      }
      catch (error) {
        signal.throwIfAborted()
        await fsp.appendFile(logPath, `${error.message}\n`)
        throw new Error(`${error.message} 请查看日志：${logPath}`, { cause: error })
      }
      await fsp.appendFile(logPath, `实际 store：${selection.storeDir}\n${selection.detail}\n`)
      storeArgs = ['--store-dir', selection.storeDir]
      if (!existingModules) storeArgs.push('--config.confirm-modules-purge=false')
      marker = selection.marker
    }
    if (offline) {
      await runPnpm(project, ['install', '--offline', '--frozen-lockfile', '--ignore-scripts', ...storeArgs, '--reporter=append-only'], '正在从随附文件准备离线依赖，无需联网。', invocation, signal, marker)
      return
    }
    if (importLock) await runPnpm(project, ['import'], '正在读取工程的依赖锁文件。', invocation, signal)
    const frozen = !automatic && !changed && fs.existsSync(path.join(project.root, 'pnpm-lock.yaml'))
    await runPnpm(project, ['install', '--prefer-offline', ...storeArgs, '--reporter=append-only', frozen ? '--frozen-lockfile' : '--no-frozen-lockfile'], '正在准备项目依赖，优先使用本机缓存。', invocation, signal, marker)
  }

  async function trackInstallation(work) {
    if (installation) throw new Error('正在准备工程依赖，请等待完成。')
    const controller = new AbortController()
    const done = Promise.resolve().then(() => work(controller.signal))
    const current = { controller, done }
    installation = current
    try { return await done }
    finally { if (installation === current) installation = undefined }
  }

  function install(project, options = {}) {
    return trackInstallation(signal => installDependencies(project, options, signal))
  }

  /** Resolve the actual runtime, not the Electron host process or PATH. A
   * failed or cancelled probe is retried on the next project open. */
  function getToolchain(project, invocation, signal) {
    if (!toolchainPromise) {
      const query = async (args) => {
        const { stdout } = await promisify(execFile)(invocation.executable, args, {
          cwd: project.root, env: invocation.env, windowsHide: true, timeout: 15000, signal,
        })
        return stdout.trim().split(/\r?\n/).at(-1)
      }
      toolchainPromise = (async () => {
        const toolchain = JSON.parse(await query(['-e', 'console.log(JSON.stringify({platform:process.platform,arch:process.arch,nodeVersion:process.versions.node}))']))
        let pnpmVersion
        try {
          const pkg = JSON.parse(await fsp.readFile(path.join(path.dirname(pnpm), '..', 'package.json'), 'utf8'))
          if (pkg.name === 'pnpm' && typeof pkg.version === 'string') pnpmVersion = pkg.version
        }
        catch (error) { if (error.code !== 'ENOENT') throw error }
        pnpmVersion ||= await query([pnpm, ...pnpmOptions, '--version'])
        if (!/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(pnpmVersion)) throw new Error('无法识别随附 pnpm 版本。')
        return { ...toolchain, pnpmVersion }
      })()
      toolchainPromise.catch(() => { toolchainPromise = undefined })
    }
    return toolchainPromise
  }

  async function refreshManifest(project) {
    try { project.manifest = JSON.parse(await fsp.readFile(path.join(project.root, 'package.json'), 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      project.manifest = {}
    }
  }

  /** Normal open path for both hosts. Pass the directory produced by
   * scripts/runtime-pack.cjs as options.runtimePack for offline provisioning.
   * changed means an explicitly changed manifest; importLock requires host consent.
   * A shared result's reused flag refers to the baseline install, not the view.
   */
  function prepare(project, resources, options = {}) {
    return trackInstallation(async signal => {
      signal.throwIfAborted()
      const { detachView } = require('./runtime-view.cjs')
      const { prepareSharedRuntime } = require('./shared-runtime.cjs')
      // The selected project may have been modified by an external agent or
      // an earlier Studio operation since inspectProject first read it.
      await refreshManifest(project)
      signal.throwIfAborted()
      const invocation = await nodeInvocation(node)
      let fallbackReported = false
      const reportFallback = detail => {
        if (fallbackReported) return
        fallbackReported = true
        status('无法使用共享运行时，改用工程独立安装。', detail)
      }
      let toolchain
      try { toolchain = await getToolchain(project, invocation, signal) }
      catch (error) {
        signal.throwIfAborted()
        await prepareLog()
        await fsp.appendFile(logPath, `无法识别共享运行环境工具链，尝试私有准备：${error.message}\n`)
        reportFallback(error.message)
      }
      signal.throwIfAborted()
      if (toolchain) {
        const shared = await prepareSharedRuntime(project, resources, {
          ...options, userData, toolchain, signal, onFallback: reportFallback,
          runPnpm: (cwd, args) => runPnpm({ root: cwd }, args, '正在准备共享运行环境。', invocation, signal),
        })
        signal.throwIfAborted()
        if (shared) {
          await prepareLog()
          await fsp.appendFile(logPath, `共享运行时：${shared.runtimeRoot}（${shared.reused ? '复用' : '新建'}）\n`)
          status('共享运行时已就绪。', shared.runtimeRoot)
          return shared
        }
      }
      const detached = await detachView(project.root, userData)
      signal.throwIfAborted()
      await refreshManifest(project)
      if (!fallbackReported) status('使用工程自身的私有依赖环境。')
      const preparation = await dependencyPreparation(project, resources, {
        runtimePack: options.runtimePack, platform: toolchain?.platform, arch: toolchain?.arch,
      })
      signal.throwIfAborted()
      // External pnpm may have installed some dependencies while leaving our
      // other package links in place. Rebuild every detached link privately,
      // even if a user-installed CLI still makes the project look prepared.
      const installed = preparation.needsInstall || detached.removed > 0 || !!options.changed || !!options.importLock
      if (installed) {
        await installDependencies(project, {
          ...preparation, automatic: true, changed: options.changed, importLock: options.importLock,
        }, signal, invocation, true)
      }
      return { mode: 'private', installed }
    })
  }

  async function start(project) {
    const message = '正在启动编辑器，首次编译可能需要一些时间。'
    status(message)
    const cli = path.join(project.root, 'node_modules', '@slidev', 'cli', 'bin', 'slidev.mjs')
    const port = await freePort()
    const server = await launch([cli, project.entry, '--port', String(port), '--remote', '--bind', '127.0.0.1', '--log', 'info'], project.root,
      line => { if (line.trim()) status(message, line.trim()) })
    const origin = `http://127.0.0.1:${port}/`
    const deadline = Date.now() + 180000
    const exited = exit.then(code => { throw new Error(`编辑器已退出（${code ?? server.signalCode}），请查看日志：${logPath}`) })
    exited.catch(() => {})
    try {
      while (Date.now() < deadline) {
        if (child !== server) throw new Error('编辑器启动已取消。')
        const ready = await Promise.race([
          exited,
          fetch(origin, { signal: AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - Date.now()))) })
            .then(response => response.ok && response.headers.get('Content-Type')?.includes('text/html'))
            .catch(() => false),
        ])
        if (ready) return origin
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      throw new Error(`编辑器启动超过 3 分钟，请查看日志：${logPath}`)
    }
    catch (error) {
      await stop()
      throw error
    }
  }

  async function stop() {
    const pending = installation
    pending?.controller.abort(new Error('依赖准备已取消。'))
    try { await stopChild() }
    finally { await pending?.done.catch(() => {}) }
  }

  async function stopChild() {
    const running = child
    child = null
    if (!running || running.exitCode !== null) return
    if (process.platform === 'win32') {
      const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
      await promisify(execFile)(taskkill, ['/pid', String(running.pid), '/T', '/F'], { windowsHide: true }).catch(() => {})
    }
    else {
      try { process.kill(-running.pid, 'SIGTERM') } catch {}
    }
    await Promise.race([exit.catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))])
    if (running.exitCode === null) {
      try {
        if (process.platform === 'win32') running.kill()
        else process.kill(-running.pid, 'SIGKILL')
      }
      catch {}
    }
  }

  return { install, prepare, start, stop, get logPath() { return logPath } }
}

module.exports = { nodeInvocation, nodeEnvironment, createRuntime }
