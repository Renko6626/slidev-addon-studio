const status = document.getElementById('status')
const progress = document.getElementById('progress-bar')
const elapsed = document.getElementById('elapsed')
const detail = document.getElementById('detail')
const buttons = [...document.querySelectorAll('[data-action]')]
let startedAt = 0
let timer = null
function updateElapsed() {
  const seconds = Math.floor((Date.now() - startedAt) / 1000)
  elapsed.textContent = `已用时 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
function working(value) {
  document.body.dataset.working = String(value)
  progress.hidden = !value
  elapsed.hidden = !value
  detail.hidden = !value || !detail.textContent
  if (value && timer === null) {
    startedAt = Date.now()
    updateElapsed()
    timer = setInterval(updateElapsed, 1000)
  }
  else if (!value && timer !== null) {
    clearInterval(timer)
    timer = null
  }
  for (const button of buttons) button.disabled = button.dataset.pending === 'true'
    || value && !['logs', 'clientInfo', 'clientUpdate'].includes(button.dataset.action)
}
window.studioDesktop.onStatus(update => {
  status.textContent = update.message
  detail.textContent = update.detail || ''
  progress.setAttribute('aria-valuetext', update.message)
  working(update.working)
})
for (const button of buttons) button.addEventListener('click', async () => {
  const clientAction = ['clientInfo', 'clientUpdate'].includes(button.dataset.action)
  const pending = clientAction ? buttons.filter(item => ['clientInfo', 'clientUpdate'].includes(item.dataset.action)) : [button]
  const label = button.textContent
  const projectAction = !['logs', 'clientInfo', 'clientUpdate'].includes(button.dataset.action)
  if (projectAction) working(true)
  else {
    for (const item of pending) { item.dataset.pending = 'true'; item.disabled = true }
    if (button.dataset.action === 'clientUpdate') button.textContent = '正在检查… / Checking…'
  }
  try {
    const result = button.dataset.action === 'studioUpdate'
      ? await window.studioDesktop.studioUpdate()
      : await window.studioDesktop.perform(button.dataset.action)
    if (result.error && projectAction) status.textContent = result.error
  }
  catch (error) { if (projectAction) status.textContent = error.message; else console.error(error) }
  finally {
    if (projectAction) working(false)
    else {
      button.textContent = label
      for (const item of pending) delete item.dataset.pending
      working(document.body.dataset.working === 'true')
    }
  }
})
