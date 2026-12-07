// Build an ordinary deck against this checkout, not the published addon
// named in its example manifest. All dependencies come from the frozen install.
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('@slidev/cli/package.json')), 'bin/slidev.mjs')
const version = require('@slidev/cli/package.json').version
const deck = await mkdtemp(join(tmpdir(), 'studio-source-build-'))
try {
  await cp(join(root, 'examples/human-agent'), deck, {
    recursive: true,
    filter: path => !['node_modules', 'dist', '.git'].includes(basename(path)),
  })
  const manifestPath = join(deck, 'package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.devDependencies['slidev-addon-studio'] = `file:${root}`
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
  const modules = join(deck, 'node_modules')
  await mkdir(modules)
  // Reuse actual package directories through fresh links; never modify the
  // existing dependency tree or install the example's npm addon.
  for (const name of await readdir(join(root, 'node_modules'))) {
    if (name.startsWith('.') || name === 'slidev-addon-studio') continue
    const source = await realpath(join(root, 'node_modules', name))
    await symlink(source, join(modules, name), 'junction')
  }
  await symlink(root, join(modules, 'slidev-addon-studio'), 'junction')
  assert.equal(await realpath(join(modules, 'slidev-addon-studio')), await realpath(root))
  console.log(`Building clean example against checkout using Slidev ${version}`)
  const result = spawnSync(process.execPath, [cli, 'build', 'slides.md', '--base', '/studio-ci/', '--without-notes', '--download', 'false'], {
    cwd: deck, stdio: 'inherit', env: { ...process.env, CI: 'true', NODE_ENV: 'production' },
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, 'Slidev build failed')
  const output = join(deck, 'dist')
  assert.match(await readFile(join(output, 'index.html'), 'utf8'), /\/studio-ci\//)
  assert.deepEqual(await readFile(join(output, 'portrait.svg')), await readFile(join(deck, 'public/portrait.svg')))
  const assets = await readdir(join(output, 'assets'), { recursive: true })
  let hasCounter = false
  assert.ok(!assets.some(name => /StudioRoot|InlineEditor|TableEditorLayer/.test(name)), 'Editor-only chunks entered production')
  for (const asset of assets.filter(name => name.endsWith('.js'))) {
    const source = await readFile(join(output, 'assets', asset), 'utf8')
    if (source.includes('studio-correct-count')) hasCounter = true
    assert.ok(!source.includes('data-studio-src'), `Editor source annotations entered production: ${asset}`)
  }
  assert.ok(hasCounter, 'Example output is missing the addon’s quiz counter')
  console.log('Clean source-deck build passed.')
}
finally {
  await rm(deck, { recursive: true, force: true })
}
