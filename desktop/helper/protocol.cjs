const readline = require('node:readline')

function connect(input, output, dispatch, onClose = () => {}) {
  let sequence = 0
  const pending = new Map()
  const lines = readline.createInterface({ input, crlfDelay: Infinity })
  let closed = false
  const buffer = message => output.write(JSON.stringify(message) + '\n')
  function request(method, params = {}) {
    if (closed) return Promise.reject(new Error('宿主连接已关闭。'))
    return new Promise((resolve, reject) => {
      const id = ++sequence
      pending.set(id, { resolve, reject })
      buffer({ id, method, params })
    })
  }
  lines.on('line', async line => {
    try {
      const message = JSON.parse(line)
      if (typeof message.method === 'string') {
        try {
          const result = await dispatch(message.method, message.params ?? {})
          if (message.id != null) buffer({ id: message.id, result: result ?? null })
        }
        catch (error) {
          if (message.id != null) buffer({ id: message.id, error: error.message || String(error) })
          else console.error(error)
        }
      }
      else if (pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id)
        pending.delete(message.id)
        if (message.error != null) reject(new Error(message.error))
        else resolve(message.result)
      }
    }
    catch (error) { console.error('Helper protocol:', error.message) }
  })
  lines.once('close', () => {
    closed = true
    for (const { reject } of pending.values()) reject(new Error('宿主连接已关闭。'))
    pending.clear()
    onClose()
  })
  return { request, notify(method, params) { if (!closed) buffer({ method, params }) } }
}

module.exports = { connect }
