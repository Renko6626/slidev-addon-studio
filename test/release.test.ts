import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const { releaseInfo, setVersion, collectArtifacts, publish } = createRequire(import.meta.url)('../scripts/release.cjs')
const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'studio-release-'))
  roots.push(parent)
  const root = join(parent, 'repo')
  mkdirSync(join(root, 'desktop/src-tauri'), { recursive: true })
  mkdirSync(join(root, 'examples/human-agent'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.5.5', name: 'addon' }))
  writeFileSync(join(root, 'desktop/package.json'), JSON.stringify({ version: '0.5.5', name: 'desktop' }))
  writeFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), '{"version":"0.5.5"}')
  writeFileSync(join(root, 'desktop/src-tauri/Cargo.toml'), '[package]\nname = "slidev-studio"\nversion = "0.5.5"\n')
  writeFileSync(join(root, 'desktop/src-tauri/Cargo.lock'), '[[package]]\nname = "slidev-studio"\nversion = "0.5.5"\n')
  writeFileSync(join(root, 'examples/human-agent/package.json'), '{"devDependencies":{"slidev-addon-studio":"old"}}')
  return root
}

it('sets addon and desktop versions independently and synchronizes their declarations', () => {
  const root = fixture()
  setVersion(root, 'studio', '0.6.0')
  expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).toBe('0.6.0')
  expect(JSON.parse(readFileSync(join(root, 'examples/human-agent/package.json'), 'utf8')).devDependencies['slidev-addon-studio']).toBe('npm:@renko_1055/slidev-addon-studio@0.6.0')
  expect(JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version).toBe('0.5.5')
  setVersion(root, 'desktop', '0.8.0')
  expect(JSON.parse(readFileSync(join(root, 'desktop/package.json'), 'utf8')).version).toBe('0.8.0')
  expect(JSON.parse(readFileSync(join(root, 'desktop/src-tauri/tauri.conf.json'), 'utf8')).version).toBe('0.8.0')
  for (const name of ['Cargo.toml', 'Cargo.lock']) expect(readFileSync(join(root, 'desktop/src-tauri', name), 'utf8')).toContain('version = "0.8.0"')
  expect(() => setVersion(root, 'studio', '0.5.0-offline.1')).toThrow('X.Y.Z')
  expect(() => setVersion(root, 'desktop', '01.5.0')).toThrow('X.Y.Z')
  expect(releaseInfo(root)).toMatchObject({ studioVersion: '0.6.0', desktopVersion: '0.8.0' })
})

function readyRelease() {
  const root = fixture()
  setVersion(root, 'studio', '0.6.0'); setVersion(root, 'desktop', '0.8.0')
  mkdirSync(join(root, 'docs/releases'), { recursive: true })
  writeFileSync(join(root, 'docs/releases/desktop-0.8.0.md'), '# Desktop 0.8.0\n\nUser notes\n')
  const info = releaseInfo(root)
  mkdirSync(join(root, 'desktop/out'), { recursive: true })
  mkdirSync(join(root, 'desktop/resources/studio-resources'), { recursive: true })
  writeFileSync(info.sourceInstaller, 'installer fixture')
  writeFileSync(info.sourceZip, 'portable fixture')
  writeFileSync(info.sourceAddon, 'published addon fixture')
  collectArtifacts(info)
  return { root, info }
}

it('collects both Tauri assets, addon and checksum sheet without overwriting a released version', () => {
  const { root, info } = readyRelease()
  expect(info.directory).toBe(join(root, '../release/studio/0.8.0'))
  expect(readFileSync(info.installer, 'utf8')).toBe('installer fixture')
  expect(readFileSync(info.zip, 'utf8')).toBe('portable fixture')
  expect(readFileSync(info.checksums, 'utf8')).toContain('  Slidev-Studio-Tauri-0.8.0-x64-setup.exe\n')
  expect(readFileSync(info.checksums, 'utf8')).toContain('  Slidev-Studio-Tauri-0.8.0-win32-x64-online.zip\n')
  expect(() => collectArtifacts(info)).toThrow('EEXIST')
})

it('requires notes and valid checksums even in the offline publish preview', () => {
  const { root, info } = readyRelease()
  const forbidden = () => { throw new Error('Must not invoke GitHub') }
  expect(() => publish(info, true, forbidden)).not.toThrow()
  writeFileSync(info.zip, 'changed')
  expect(() => publish(info, true, forbidden)).toThrow('校验表')
  rmSync(join(root, 'docs/releases/desktop-0.8.0.md'))
  expect(() => publish(info, true, forbidden)).toThrow('desktop-0.8.0.md')
})

it('publishes the four checked files with the verified tag and Latest by default', () => {
  const { root, info } = readyRelease()
  const calls: string[][] = []
  const fake = (_command: string, args: string[]) => { calls.push(args); return { status: 0 } }
  publish(info, false, fake)
  expect(calls[0]).toEqual(['release', 'create', 'desktop-v0.8.0', info.installer, info.zip, info.addon, info.checksums,
    '--repo', 'Renko6626/slidev-addon-studio', '--verify-tag', '--title', 'Desktop 0.8.0', '--notes-file',
    join(root, 'docs/releases/desktop-0.8.0.md'), '--latest'])
  publish(info, false, fake, true)
  expect(calls[1].slice(-2)).toEqual(['--prerelease', '--latest=false'])
})
