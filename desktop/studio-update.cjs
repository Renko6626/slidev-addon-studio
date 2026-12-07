const path = require('node:path')
const { compareStudioVersions } = require('./studio-packages.cjs')
const { readProjectStudio, enableStudio } = require('./projects.cjs')

/** One explicitly requested update; the host owns dialogs, saving and processes. */
async function runStudioUpdate({ packages, resources, project, save, stop, open, confirm, status = () => {} }) {
  status({ message: '正在检查编辑器更新…' })
  const local = await packages.local()
  const latest = await packages.check()
  if (latest.version === local.version && latest.integrity !== local.integrity)
    throw new Error(`Studio ${local.version} 的本地文件与发布版本不一致，请重新安装客户端。`)
  const target = compareStudioVersions(latest.version, local.version) > 0 ? latest : local
  const installed = project ? await readProjectStudio(project) : null
  const currentVersion = installed ? installed.installedVersion ?? installed.expectedVersion : null
  if (project && !currentVersion) throw new Error('无法读取当前工程的 Studio 版本，请先完成工程依赖安装。')
  const canUpdate = compareStudioVersions(target.version, currentVersion ?? local.version) > 0
  const notes = canUpdate ? await packages.notes(target.version) : ''
  const accepted = await confirm({ notes, size: target.size, cached: !!target.archive, projectName: project ? path.basename(project.root) : null, currentVersion, localVersion: local.version, latestVersion: latest.version, targetVersion: target.version, canUpdate })
  if (!canUpdate || !accepted) {
    status({ message: canUpdate ? '已取消编辑器更新。' : '当前已是最新版。' })
    return { ok: true }
  }
  status({ message: target.archive ? `正在使用本机编辑器 ${target.version}…` : `正在下载编辑器 ${target.version}…` })
  const archive = target.archive ? target : await packages.acquire(target)
  if (!project) {
    status({ message: `编辑器 ${archive.version} 已准备好，新建工程将使用这个版本。` })
    return { ok: true }
  }
  status({ message: '正在保存当前文稿…' })
  if (!await save()) { status({ message: '保存未完成，已停止编辑器更新。' }); return { ok: false } }
  await stop()
  status({ message: `正在应用编辑器 ${archive.version}…` })
  await enableStudio(project, resources, archive)
  status({ message: '正在准备依赖并重启编辑器…' })
  if (!await open(project)) throw new Error('编辑器更新后未能重新打开工程，请查看运行日志并重新打开工程。')
  status({ message: `编辑器已更新到 ${archive.version}。` })
  return { ok: true }
}

async function confirmStudioUpdate(dialog, window, info) {
  const current = info.currentVersion ?? info.localVersion
  const detail = [
    info.projectName ? `工程：${info.projectName}` : '',
    `当前版本 ${current} → 最新版本 ${info.targetVersion}`,
    ...(info.canUpdate ? [
      info.cached ? '新版编辑器已下载，无需重复下载。' : info.size > 0 ? `下载大小：${Math.ceil(info.size / 1024)} KB` : '编辑器下载通常只有几百 KB。',
      info.notes ? `更新说明：\n${info.notes.slice(0, 2500)}` : '',
      info.projectName
        ? '仅更新当前工程的编辑器，不改动文稿内容或其他工程。保存后自动重新准备依赖并重进编辑器；如有新增依赖，可能需要联网下载。'
        : '下载后的编辑器将用于新建工程，不改动已有工程。',
    ] : ['当前已是最新版。']),
  ].filter(Boolean).join('\n\n')
  const result = await dialog.showMessageBox(window, {
    type: 'info', message: info.canUpdate ? '发现编辑器更新' : '当前已是最新版',
    detail, buttons: info.canUpdate ? ['稍后', info.projectName ? '立即更新' : '下载更新'] : ['知道了'], defaultId: 0, cancelId: 0,
  })
  return info.canUpdate && result.response === 1
}

module.exports = { runStudioUpdate, confirmStudioUpdate }
