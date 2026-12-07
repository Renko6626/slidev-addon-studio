// Launch the actual bundled Helper with a minimal native-dialog simulator.
// No editor/browser automation: verify real HTTP readiness and stop semantics.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { connect } = require('../helper/protocol.cjs')

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-tauri-smoke-'))
  const resources = path.resolve(__dirname, '../resources')
  const userData = path.join(root, 'data')
  const projects = [path.join(root, 'one'), path.join(root, 'two')]
  let next = 0, origin, saved = 0
  const child = spawn(process.execPath, [
    path.join(resources, 'helper/main.cjs'), path.join(resources, 'studio-resources'),
    userData, root, path.join(resources, 'pnpm/bin/pnpm.cjs'), require('../package.json').version,
  ], { stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = once(child, 'exit')
  const host = connect(child.stdout, child.stdin, (method, params) => {
    if (method === 'saveDialog') return { canceled: false, filePath: projects[next++] }
    if (method === 'welcome') { origin = undefined; return null }
    if (method === 'editor') { origin = params.origin; return null }
    if (method === 'save') { saved++; return true }
    if (method === 'status') { console.log(params.message, params.detail || ''); return }
    if (method === 'message') { console.error(params.message, params.detail); return { response: params.cancelId ?? 0 } }
    throw new Error('Unexpected host call: ' + method)
  })
  try {
    for (const project of projects) {
      assert.deepEqual(await host.request('perform', { action: 'new' }), { ok: true })
      assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+\/$/)
      const response = await fetch(origin)
      assert.equal(response.ok, true)
      assert.match(response.headers.get('content-type'), /text\/html/)
      assert.equal(JSON.parse(await fs.readFile(path.join(project, 'node_modules/@slidev/cli/package.json'), 'utf8')).version, '52.19.0')
      const realPath = await fs.realpath(path.join(project, 'node_modules/@slidev/cli'))
      assert.ok(realPath.startsWith(path.join(userData, 'runtimes') + path.sep))
      console.log('真实 Slidev 就绪:', origin, realPath)
      const stopped = origin
      assert.deepEqual(await host.request('perform', { action: 'close' }), { ok: true })
      await assert.rejects(fetch(stopped, { signal: AbortSignal.timeout(3000) }))
    }
    const a = await fs.realpath(path.join(projects[0], 'node_modules/@slidev/cli'))
    const b = await fs.realpath(path.join(projects[1], 'node_modules/@slidev/cli'))
    assert.equal(a,b)
    assert.equal(saved,2)
    assert.equal(await host.request('quit'),true)
    child.stdin.end()
    assert.deepEqual(await exited,[0,null])
    console.log('Helper shared runtime smoke: PASS')
  }
  finally {
    child.stdin.end()
    await exited.catch(() => {})
    await fs.rm(root,{ recursive:true,force:true })
  }
}
main().catch(error => { console.error(error); process.exitCode=1 })
