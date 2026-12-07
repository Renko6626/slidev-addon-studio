const path = require('node:path')
const { connect } = require('./protocol.cjs')
const { createController } = require('./controller.cjs')

const [resources, userData, documents, pnpm, version, runtimePack] = process.argv.slice(2)
if (![resources, userData, documents, pnpm].every(value => value && path.isAbsolute(value))) {
  throw new Error('Node Helper requires absolute resource, data, documents and pnpm paths.')
}
const host = connect(process.stdin, process.stdout, dispatch, () => {
  controller.shutdown().finally(() => process.exit(0))
})
const controller = createController({
  resources, userData, documents, pnpm, version, runtimePack: runtimePack || undefined,
  nodeExecutable: process.execPath, host,
})

function dispatch(method, params) {
  switch (method) {
    case 'perform': return controller.perform(params.action)
    case 'update': return controller.studioUpdate()
    case 'playback': return controller.exportWebPlayback()
    case 'manage': return controller.manageProject(params.action)
    case 'quit': return controller.quit()
    case 'status': return controller.status()
    default: throw new Error('不支持的宿主请求。')
  }
}
