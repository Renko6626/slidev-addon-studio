const path = require('node:path')
const fsSync = require('node:fs')
const business = fsSync.existsSync(path.join(__dirname, '../desktop/projects.cjs'))
  ? path.join(__dirname, '../desktop') : path.join(__dirname, '../../desktop')
const load = name => require(path.join(business, name))
const { createClientUpdates } = load('client-updates.cjs')
// Existing business modules accept these small native adapters; all native UI
// requests are handled by the Rust host, not an HTTP endpoint.
function createController({ nodeExecutable, pnpm, userData, documents, resources, version = '0.5.5', runtimePack, host }) {
  const window = { isDestroyed: () => quitting }
  const dialog = {
    showMessageBox: (_window, options) => host.request('message', options),
    showOpenDialog: (_window, options) => host.request('openDialog', options),
    showSaveDialog: (_window, options) => host.request('saveDialog', options),
  }
  const shell = {
    openPath: path => host.request('openPath', { path }),
    openExternal: url => host.request('openExternal', { url }),
  }
  const clipboard = { writeText: text => host.notify('clipboard', { text }) }
  const { exists, inspectProject, createProject, enableStudio, readProjectStudio, saveProjectCopy, extractProjectArchive, dependencyPreparation } = load('projects.cjs')
  const fs = require('node:fs/promises')
  const { createRuntime } = load('runtime.cjs')
  const { createStudioPackageSource } = load('studio-packages.cjs')
  const { runStudioUpdate, confirmStudioUpdate } = load('studio-update.cjs')
  const { createProjectManagement } = load('project-management.cjs')
  const { createWebPlaybackExporter, runWebPlaybackExport } = load('web-playback.cjs')

  let current = null
  let lastProject = null
  let working = false
  let quitting = false
  let lastStatus = { message: '', logPath: '' }
  const packages = createStudioPackageSource({ resources, userData })
  const clientUpdates = createClientUpdates({ resources, currentVersion: version, dialog, shell, getWindow: () => window, variant: 'tauri' })
  function reportStatus(status) {
    lastStatus = { ...status, working }
    if (!quitting) host.notify('status', lastStatus)
  }
  const runtime = createRuntime({
    nodeExecutable, pnpm, userData,
    onStatus: reportStatus,
  })
  const webPlayback = createWebPlaybackExporter({ nodeExecutable, userData })
  const manageProject = createProjectManagement({
    getWindow: () => window, getProject: () => current ?? lastProject,
    getLogPath: () => runtime.logPath, isWorking: () => working,
    dialog, shell, clipboard,
    recover: async (action, project) => {
      working = true
      try {
        if (action === 'reload') await openPrepared(await inspectProject(project.entry))
        else {
          await runtime.stop()
          current = null
          await showWelcome()

        }
      }
      catch (error) {
        if (!current) await showWelcome(error instanceof Error ? error.message : String(error))
        throw error
      }
      finally { working = false; reportStatus(lastStatus) }
    },
  })

  async function showWelcome(message = '') {
    lastStatus = { message, logPath: runtime.logPath, working }
    await host.request('welcome', lastStatus)
  }

  async function ensureSaved() {
    if (!current) return true
    let saved
    try {
      saved = await host.request('save')
    }
    catch { saved = false }
    if (saved === true) return true
    if (saved === false) {
      await dialog.showMessageBox(window, { type: 'warning', message: '当前工程尚未保存成功。', detail: '请在编辑器中检查保存状态，完成保存后再试。', buttons: ['返回编辑器'] })
      return false
    }
    const result = await dialog.showMessageBox(window, {
      type: 'question', message: '当前编辑器没有提供保存接口。',
      detail: '请先自行保存文件。继续将执行本次工程操作；启用应用随附的 Studio 后可以自动完成保存。',
      buttons: ['取消', '已自行保存，继续'], defaultId: 0, cancelId: 0,
    })
    return result.response === 1
  }

  async function chooseDestination(title, defaultPath) {
    const result = await dialog.showSaveDialog(window, { title, defaultPath, buttonLabel: '选择工程文件夹' })
    return result.canceled ? null : result.filePath
  }

  async function chooseProject() {
    const result = await dialog.showOpenDialog(window, { title: '打开 Slidev 工程文件夹', properties: ['openDirectory'] })
    if (result.canceled) return null
    return chooseProjectEntry(result.filePaths[0])
  }

  async function chooseProjectEntry(root) {
    let entry = path.join(root, 'slides.md')
    if (!await exists(entry)) {
      const file = await dialog.showOpenDialog(window, { title: '选择幻灯片入口', defaultPath: root, properties: ['openFile'], filters: [{ name: 'Slidev Markdown', extensions: ['md'] }] })
      if (file.canceled) return null
      entry = file.filePaths[0]
    }
    return inspectProject(entry)
  }

  async function prepareExisting(project) {
    if ((await readProjectStudio(project)).configured) return { changed: false }
    const studio = await packages.local()
    const result = await dialog.showMessageBox(window, {
      type: 'question', message: `在这个工程中启用 Studio ${studio.version}？`,
      detail: '将添加本机已有的 Studio 包，并更新工程的 Studio 依赖及启用配置。保留现有 Slidev、主题、Vue 版本和文稿；随后使用内置 pnpm 准备依赖。',
      buttons: ['启用 Studio', '保留工程现有环境', '取消'], defaultId: 0, cancelId: 2,
    })
    if (result.response === 2) return null
    if (result.response === 1) return { changed: false }
    return { changed: true, enable: true }
  }

  async function openPrepared(project, { changed = false, enable = false } = {}) {
    lastProject = project
    const importLock = !await exists(path.join(project.root, 'pnpm-lock.yaml'))
      && (await exists(path.join(project.root, 'package-lock.json')) || await exists(path.join(project.root, 'yarn.lock')))
      && (enable || changed || (await dependencyPreparation(project, resources, { runtimePack })).needsInstall)
    if (importLock) {
      const result = await dialog.showMessageBox(window, {
        type: 'question', message: '使用内置 pnpm 准备这个工程的依赖？',
        detail: '将从现有 npm/Yarn 锁文件生成 pnpm-lock.yaml，保留原锁文件。若不想转换，请取消并在外部准备好依赖后打开。',
        buttons: ['取消', '转换并准备依赖'], defaultId: 0, cancelId: 0,
      })
      if (result.response !== 1) return false
    }
    if (quitting) return false
    if (enable) {
      await enableStudio(project, resources, await packages.local())
    }
    await runtime.stop()
    current = null
    await showWelcome('正在准备工程。')
    if (quitting) return false
    await runtime.prepare(project, resources, { changed: changed || enable, importLock, runtimePack })
    if (quitting) return false
    const origin = await runtime.start(project)
    if (quitting) { await runtime.stop(); return false }
    current = { ...project, origin }
    try { await host.request('editor', { origin, title: `Slidev Studio — ${path.basename(project.root)}` }) }
    catch (error) {
      current = null
      await runtime.stop()
      throw new Error(`编辑器页面加载失败：${error.message}。请查看日志：${runtime.logPath}`)
    }
    return true
  }

  async function perform(action) {
    if (action === 'clientInfo' || action === 'clientUpdate') return clientUpdates(action === 'clientInfo' ? 'info' : 'check')
    if (action === 'openFolder') {
      if (!current) return { ok: false, error: '请先打开一个工程。' }
      const error = await shell.openPath(current.root)
      return error ? { ok: false, error } : { ok: true }
    }
    if (action === 'logs') {
      if (runtime.logPath) await shell.openPath(runtime.logPath)
      return { ok: true }
    }
    if (!['new', 'open', 'import', 'save', 'saveAs', 'close'].includes(action)) return { ok: false, error: '不支持的工程操作。' }
    if (quitting || working) return { ok: false, error: '正在准备工程，请等待当前操作完成。' }
    working = true
    try {
      if (!await ensureSaved()) return { ok: false }
      if (action === 'save') return { ok: true }
      if (action === 'close') {
        await runtime.stop(); current = null
        await showWelcome()

        return { ok: true }
      }
      let project
      let settings = { changed: false }
      if (action === 'new') {
        const destination = await chooseDestination('新建 Slidev 工程', path.join(documents, '新的演示'))
        if (!destination) return { ok: false }
        reportStatus({ message: '正在创建工程文件。', logPath: runtime.logPath })
        project = await createProject(destination, resources, { studioPackage: await packages.local(), runtimePack })
        settings.changed = true
      }
      else if (action === 'open') {
        project = await chooseProject()
        if (!project) return { ok: false }
        settings = await prepareExisting(project)
        if (!settings) return { ok: false }
      }
      else if (action === 'import') {
        const archive = await dialog.showOpenDialog(window, { title: '导入 Studio 工程 ZIP', properties: ['openFile'], filters: [{ name: 'Studio 工程 ZIP', extensions: ['zip'] }] })
        if (archive.canceled) return { ok: false }
        const source = archive.filePaths[0]
        const destination = await chooseDestination('选择空文件夹解包工程', path.join(documents, path.basename(source, path.extname(source))))
        if (!destination) return { ok: false }
        reportStatus({ message: '正在解包工程。', logPath: runtime.logPath })
        await extractProjectArchive(await fs.readFile(source), destination)
        project = await chooseProjectEntry(destination)
        if (!project) return { ok: false }
        settings = await prepareExisting(project)
        if (!settings) return { ok: false }
      }
      else {
        if (!current) return { ok: false, error: '请先打开一个工程。' }
        const destination = await chooseDestination('工程另存为', `${current.root}-副本`)
        if (!destination) return { ok: false }
        const response = await fetch(`${current.origin}@studio/project.zip`)
        if (!response.ok || !response.headers.get('Content-Type')?.includes('application/zip'))
          throw new Error('当前工程未能导出，请返回“文件”页核对错误信息。')
        const data = Buffer.from(await response.arrayBuffer())
        await saveProjectCopy(data, destination, current.root)
        project = await inspectProject(path.join(destination, path.relative(current.root, current.entry)))
      }
      return { ok: await openPrepared(project, settings) }
    }
    catch (error) {
      if (quitting) return { ok: false }
      const message = error instanceof Error ? error.message : String(error)
      await dialog.showMessageBox(window, { type: 'error', message: '工程操作未完成', detail: message, buttons: ['知道了'] })
      if (!current) await showWelcome(message)
      return { ok: false, error: message }
    }
    finally {
      working = false
      reportStatus(lastStatus)
    }
  }

  async function studioUpdate() {
    if (quitting || working) return { ok: false, error: '正在准备工程，请等待当前操作完成。' }
    working = true
    try {
      const project = current ? await inspectProject(current.entry) : null
      return await runStudioUpdate({
        packages, resources, project, save: ensureSaved, status: status => reportStatus({ ...status, updatingEditor: true }),
        stop: async () => { await runtime.stop(); current = null },
        open: updated => openPrepared(updated, { changed: true }),
        confirm: async info => {
          if (quitting) return false
          return confirmStudioUpdate(dialog, window, info)
        },
      })
    }
    catch (error) {
      if (quitting) return { ok: false }
      const message = error instanceof Error ? error.message : String(error)
      await dialog.showMessageBox(window, { type: 'error', message: '编辑器更新未完成', detail: `${message}\n请稍后重试。\n运行日志：${runtime.logPath || '尚未启动工程'}`, buttons: ['知道了'] })
      if (!current) await showWelcome(message)
      else reportStatus({ message })
      return { ok: false, error: message }
    }
    finally {
      working = false
      reportStatus({ ...lastStatus, updatingEditor: false })
    }
  }

  async function exportWebPlayback() {
    if (quitting || working) return { ok: false, error: '正在处理工程，请等待完成。' }
    if (!current) return { ok: false, error: '请先打开一个工程。' }
    working = true
    reportStatus({ message: '正在导出网页播放包。' })
    const project = current
    let destination
    try {
      const result = await runWebPlaybackExport({
        chooseDestination: async () => {
          const selection = await dialog.showSaveDialog(window, {
            title: '导出网页播放包（Windows x64）',
            defaultPath: path.join(documents, `${path.basename(project.root)}-web.zip`),
            buttonLabel: '导出', filters: [{ name: '网页播放包 ZIP', extensions: ['zip'] }],
          })
          destination = selection.canceled ? null : selection.filePath
          return destination
        },
        save: ensureSaved,
        build: target => {
          if (quitting) throw new Error('网页播放包导出已停止。')
          return webPlayback.export(project, target, resources, runtime.logPath)
        },
      })
      if (!quitting) {
        if (result.ok) await dialog.showMessageBox(window, { type: 'info', message: '网页播放包已导出', detail: destination, buttons: ['知道了'] })
        else if (result.error) await dialog.showMessageBox(window, { type: 'error', message: '网页播放包导出未完成', detail: `${result.error}\n运行日志：${runtime.logPath}`, buttons: ['知道了'] })
      }
      return result
    }
    finally { working = false; reportStatus(lastStatus) }
  }

  async function quit() {
    if (quitting) return false
    if (working) {
      const result = await dialog.showMessageBox(window, { type: 'question', message: '正在处理工程，确定停止并退出？', buttons: ['继续等待', '退出'], defaultId: 0, cancelId: 0 })
      if (result.response !== 1) return false
    }
    else if (!await ensureSaved()) return false
    quitting = true
    await webPlayback.stop()
    await runtime.stop()
    return true
  }


  // Called when the pipe closes (including an unexpected Linux host exit).
  async function shutdown() {
    quitting = true
    await Promise.allSettled([webPlayback.stop(), runtime.stop()])
  }
  return {
    perform, studioUpdate, exportWebPlayback, manageProject, quit, shutdown,
    status: () => ({ ...lastStatus, working }),
  }
}

module.exports = { createController }
