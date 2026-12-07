import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { PassThrough } from 'node:stream'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createHash } from 'node:crypto'

const require = createRequire(import.meta.url)
const { connect } = require('../desktop-tauri/helper/protocol.cjs')
const { verifyChecksum } = require('../desktop-tauri/scripts/prepare.cjs')
const bridge = readFileSync(new URL('../desktop-tauri/bridge/studio-desktop.js', import.meta.url), 'utf8')
  .replace('__STUDIO_ORIGIN__', '"http://127.0.0.1:53001"')

describe('Tauri Helper protocol', () => {
  it('supports concurrent bidirectional requests, notifications and errors', async () => {
    const hostToHelper = new PassThrough()
    const helperToHost = new PassThrough()
    let notified: unknown
    const host = connect(helperToHost, hostToHelper, async (method: string, params: unknown) => {
      if (method === 'status') { notified = params; return }
      return '已选择目录'
    })
    const helper = connect(hostToHelper, helperToHost, async (method: string) => {
      if (method === 'bad') throw new Error('失败')
      helper.notify('status', { working: true })
      return helper.request('dialog')
    })
    await expect(host.request('open')).resolves.toBe('已选择目录')
    expect(notified).toEqual({ working: true })
    await expect(host.request('bad')).rejects.toThrow('失败')
    hostToHelper.end()
    helperToHost.end()
  })
})

describe('Tauri early bridge', () => {
  function context(origin: string, topLevel = true) {
    const calls: Array<[string, unknown]> = []
    const window: any = {
      addEventListener() {},
      __TAURI__: {
        core: { invoke(command: string, args: unknown) { calls.push([command, args]); return Promise.resolve({ ok: true }) } },
        event: { listen: () => Promise.resolve(() => {}) },
      },
    }
    window.top = topLevel ? window : {}
    runInNewContext(bridge, { window, location: { origin }, URL, document: { addEventListener() {} }, console })
    return { window, calls }
  }
  it('injects the existing contract before page startup and routes the exact actions', async () => {
    const { window, calls } = context('http://127.0.0.1:53001')
    expect(window.studioDesktop.nativeProjectManagement).toBe(true)
    await window.studioDesktop.perform('new')
    await window.studioDesktop.importProject()
    await window.studioDesktop.studioUpdate()
    await window.studioDesktop.exportWebPlayback()
    expect(calls).toEqual([
      ['studio_project', { action: 'new' }], ['studio_project', { action: 'import' }],
      ['studio_updates', undefined], ['studio_web_playback', undefined],
    ])
    expect(typeof window.studioDesktop.onStatus).toBe('function')
  })
  it('does not inject in another port or child frame', () => {
    expect(context('http://127.0.0.1:53002').window.studioDesktop).toBeUndefined()
    expect(context('http://127.0.0.1:53001', false).window.studioDesktop).toBeUndefined()
  })
})

describe('Tauri resource preparation', () => {
  it('accepts only bytes matching the named entry in Node SHASUMS256', () => {
    const bytes = Buffer.from('node')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const sums = `${digest}  win-x64/node.exe\n`
    expect(() => verifyChecksum(bytes, sums, 'win-x64/node.exe')).not.toThrow()
    expect(() => verifyChecksum(Buffer.from('bad'), sums, 'win-x64/node.exe')).toThrow('校验失败')
    expect(() => verifyChecksum(bytes, sums, 'win-arm64/node.exe')).toThrow('校验失败')
  })
})

it('keeps both client update buttons disabled during the same pending check', async () => {
  const { JSDOM } = require('jsdom')
  for (const [html, script] of [
    ['../desktop-tauri/ui/index.html', '../desktop-tauri/ui/welcome.js'],
    ['../desktop/welcome.html', '../desktop/welcome.js'],
  ]) {
    const dom = new JSDOM(readFileSync(new URL(html, import.meta.url), 'utf8'), { runScripts: 'outside-only' })
    let finish!: (result: unknown) => void
    let status!: (update: unknown) => void
    dom.window.studioDesktop = {
      perform: () => new Promise(resolve => { finish = resolve }),
      onStatus: (callback: typeof status) => { status = callback },
    }
    dom.window.eval(readFileSync(new URL(script, import.meta.url), 'utf8'))
    const check = dom.window.document.querySelector('[data-action="clientUpdate"]')
    const info = dom.window.document.querySelector('[data-action="clientInfo"]')
    check.click()
    expect(check.disabled).toBe(true)
    expect(info.disabled).toBe(true)
    expect(check.textContent).toContain('正在检查')
    status({ message: '准备工程', working: true })
    expect(check.disabled).toBe(true)
    expect(info.disabled).toBe(true)
    finish({ ok: true })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(check.disabled).toBe(false)
    expect(info.disabled).toBe(false)
    expect(check.textContent).toContain('检查客户端更新')
    dom.window.close()
  }
})
