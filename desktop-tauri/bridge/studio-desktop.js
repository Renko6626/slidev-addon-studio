/* Injected before the addon executes; configured origin is replaced by Rust. */
(() => {
  const expected = __STUDIO_ORIGIN__
  const actual = expected === 'tauri://localhost' ? location.protocol + '//' + location.host : location.origin
  if (window !== window.top || actual !== expected) return
  const invoke = (command, args) => Promise.resolve().then(() => window.__TAURI__.core.invoke(command, args))
  const windowAction = action => invoke('studio_window', { action }).catch(console.error)
  Object.defineProperty(window, 'studioDesktop', {
    value: Object.freeze({
      nativeProjectManagement: true,
      perform: action => invoke('studio_project', { action }),
      studioUpdate: () => invoke('studio_updates'),
      importProject: () => invoke('studio_project', { action: 'import' }),
      exportWebPlayback: () => invoke('studio_web_playback'),
      onStatus(callback) {
        let active = true
        const subscription = window.__TAURI__.event.listen('studio:status', event => {
          if (active) callback(event.payload)
        })
        subscription.then(() => invoke('studio_status')).then(status => {
          if (active) callback(status)
        }).catch(console.error)
        return () => { active = false; subscription.then(unlisten => unlisten()).catch(console.error) }
      },
    }),
    configurable: false,
  })
  // Record actual viewport/DPI plus script or resource errors in the same
  // project log as the Node process. The host selects the log path.
  let errorCount = 0
  function diagnostic(kind, message) {
    if (window.__TAURI__?.core && (kind !== 'error' || errorCount++ < 20))
      invoke('studio_diagnostic', {kind, message: String(message).slice(0, 2048)}).catch(() => {})
  }
  window.addEventListener('error', event => diagnostic('error', event.message || event.target?.src || event.target?.href || 'resource failed'), true)
  window.addEventListener('unhandledrejection', event => diagnostic('error', event.reason?.message || event.reason))
  window.addEventListener('load', () => diagnostic('viewport', JSON.stringify({
    url: location.href, viewport: [innerWidth, innerHeight],
    client: [document.documentElement.clientWidth, document.documentElement.clientHeight],
    screen: [screen.availWidth, screen.availHeight], dpr: devicePixelRatio,
  })), {once:true})
  // Keep the existing Electron titlebar structure. Only the reserved caption
  // area is overlaid; don't attach mouse handlers to the editor canvas.
  const barSelector = '.desktop-titlebar, .studio-titlebar--desktop'
  let controls
  function updateChrome() {
    if (controls?.isConnected) { controls.hidden = !!document.fullscreenElement; return }
    controls = document.createElement('div')
    controls.className = 'studio-tauri-caption'
    for (const [action, label, glyph] of [
      ['management', '工程管理 / Project management', '≡'], ['minimize', '最小化 / Minimize', '─'], ['maximize', '最大化 / Restore', '□'], ['close', '关闭 / Close', '×'],
    ]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.title = label
      button.setAttribute('aria-label', label)
      button.textContent = glyph
      button.addEventListener('click', () => windowAction(action))
      controls.appendChild(button)
    }
    document.body.appendChild(controls)
  }
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style')
    style.textContent = '.studio-tauri-caption{position:fixed;top:0;right:0;z-index:100000;display:flex;box-sizing:border-box;height:44px;width:138px;max-width:100vw;background:#17181c;color:#e6e7ea}.studio-tauri-caption[hidden]{display:none}.studio-tauri-caption button{flex:1 1 0;min-width:0;box-sizing:border-box;height:44px;border:0;margin:0;padding:0;background:transparent;color:inherit;text-align:center;font:18px system-ui;cursor:default}.studio-tauri-caption button:hover{background:#ffffff20}.studio-tauri-caption button:last-child:hover{background:#c42b1c}'
    document.head.appendChild(style)
    if (expected.startsWith('http://127.0.0.1:')) {
      const update = document.createElement('div')
      update.setAttribute('role', 'status')
      update.style.cssText = 'position:fixed;bottom:16px;left:50%;transform:translateX(-50%);max-width:90vw;z-index:100001;background:#252932;color:#fff;padding:10px 18px;border-radius:6px;font:13px system-ui;box-shadow:0 2px 12px #0008;pointer-events:none'
      update.hidden = true
      document.body.appendChild(update)
      window.studioDesktop.onStatus(status => {
        update.hidden = !status.updatingEditor || !status.working
        update.textContent = status.message || ''
      })
    }
    updateChrome()
    document.addEventListener('fullscreenchange', updateChrome)
  })
  document.addEventListener('mousedown', event => {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest(barSelector)) return
    if (event.target.closest('button,input,select,textarea,a,[contenteditable],label')) return
    event.preventDefault()
    windowAction(event.detail === 2 ? 'maximize' : 'drag')
  }, true)
  window.addEventListener('keyup', event => {
    if (event.key === 'Alt' && !event.ctrlKey && !event.shiftKey && !event.metaKey) { event.preventDefault(); windowAction('menu') }
  }, true)
  window.addEventListener('keydown', event => {
    const key = event.key.toLowerCase()
    let action
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (event.shiftKey && key === 'm') action = 'management'
      else if (event.shiftKey && key === 'i') action = 'devtools'
      else if (!event.shiftKey && key === 'n') action = 'new'
      else if (!event.shiftKey && key === 'o') action = 'open'
      else if (event.shiftKey && key === 's') action = 'saveAs'
    }
    if (action) { event.preventDefault(); event.stopImmediatePropagation(); if (!event.repeat) windowAction(action) }
  }, true)
})()
