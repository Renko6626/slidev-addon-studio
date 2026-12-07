const { RELEASES_URL, readBundledDesktopRelease, checkDesktopRelease } = require('./client-release.cjs')
const { compareStudioVersions } = require('./studio-packages.cjs')

function createClientUpdates({ resources, currentVersion, dialog, shell, getWindow, variant = 'electron', check = () => checkDesktopRelease({ variant }) }) {
  const owner = () => { const window = getWindow(); return window && !window.isDestroyed() ? window : null }

  async function checkUpdate() {
    const latest = await check()
    const window = owner()
    if (!window) return { ok: false }
    const newer = latest && compareStudioVersions(latest.version, currentVersion) > 0
    const download = latest?.download
    const button = download?.kind === 'installer' ? '下载安装包' : download?.kind === 'zip' ? '下载便携版' : '打开发布页'
    const detail = [
      latest ? `当前版本 ${currentVersion} → 最新版本 ${latest.version}` : `当前版本：${currentVersion}`,
      ...(newer ? [
        download?.size > 0 ? `下载大小：${(download.size / 1024 ** 2).toFixed(1)} MiB` : '',
        latest.notes ? `更新说明：\n${latest.notes.slice(0, 3000)}` : '',
        '只更新桌面应用，不改动文稿和工程内的编辑器。',
        download?.kind === 'installer' ? '下载后关闭客户端，运行安装包。' : '便携版请完整解压到新目录后运行。',
      ] : latest ? ['当前版本无需更新。'] : ['暂未找到适合本客户端的正式版本。']),
    ].filter(Boolean).join('\n\n')
    const result = await dialog.showMessageBox(window, {
      type: 'info', message: newer ? '发现客户端更新' : latest ? (latest.version === currentVersion ? '当前已是最新版' : '当前版本无需更新') : '暂未找到可下载版本',
      detail, buttons: newer ? ['稍后', button] : ['知道了'], defaultId: 0, cancelId: 0,
    })
    if (newer && result.response === 1 && owner()) {
      await shell.openExternal(download?.url ?? latest.url ?? `${RELEASES_URL}/tag/desktop-v${latest.version}`)
    }
    return { ok: true }
  }

  let checking = false
  return async function clientUpdates(action) {
    if (!owner() || checking) return { ok: false }
    checking = true
    try {
      if (action === 'check') return await checkUpdate()
      const info = readBundledDesktopRelease(resources)
      if (info.desktopVersion !== currentVersion) throw new Error('客户端版本信息不匹配，请重新准备或取得完整客户端。')
      const result = await dialog.showMessageBox(owner(), {
        type: 'info', message: `Slidev Studio 客户端 ${currentVersion}`,
        detail: `随附 Studio 编辑器：${info.studioVersion}\n已有工程保留自己的编辑器版本。\n\n${info.notes}`,
        buttons: ['关闭', '检查客户端更新', '打开发布页'], defaultId: 0, cancelId: 0,
      })
      if (!owner()) return { ok: false }
      if (result.response === 1) return await checkUpdate()
      if (result.response === 2) await shell.openExternal(RELEASES_URL)
      return { ok: true }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const window = owner()
      if (window) {
        const result = await dialog.showMessageBox(window, {
          type: 'error', message: '暂时无法检查客户端更新',
          detail: `请检查网络连接，稍后重试，或打开发布页查看下载。\n\n${message}`,
          buttons: ['关闭', '打开发布页'], defaultId: 0, cancelId: 0,
        })
        if (result.response === 1 && owner()) await shell.openExternal(RELEASES_URL)
      }
      return { ok: false, error: message }
    }
    finally { checking = false }
  }
}

module.exports = { createClientUpdates }
