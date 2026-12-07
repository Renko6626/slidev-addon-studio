// Export the dependency resources independently of Electron/Node executables.
const fs = require('node:fs/promises')
const path = require('node:path')
const { readBundledStudio } = require('../studio-packages.cjs')
const { runtimePackStore } = require('../dependency-store.cjs')
const { standardManifest, matchesStandardManifest } = require('../projects.cjs')

async function exportRuntimePack(resources, destination, platform = process.platform, arch = process.arch) {
  const studio = await readBundledStudio(resources)
  if (![platform, arch].every(part => /^[a-z0-9]+$/.test(part))) throw new Error('Runtime Pack 平台或架构无效。')
  const target = `${platform}-${arch}`
  const source = path.join(resources, 'offline', target)
  const manifest = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'))
  if (!matchesStandardManifest(manifest, standardManifest(studio.version)))
    throw new Error('Runtime Pack 的标准依赖与随附 Studio 版本不匹配。')
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'store-seed.json'])
    await fs.access(path.join(source, name))

  await runtimePackStore(source)

  // Never merge with, overwrite or recursively copy into the source pack.
  const parent = await fs.realpath(path.dirname(path.resolve(destination)))
  const output = path.join(parent, path.basename(path.resolve(destination)))
  const relative = path.relative(await fs.realpath(resources), output)
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)))
    throw new Error('Runtime Pack 输出必须在资源目录之外。')
  await fs.mkdir(output)
  try {
    for (const name of ['studio-package.json', 'slidev-addon-studio.tgz'])
      await fs.copyFile(path.join(resources, name), path.join(output, name))
    await fs.mkdir(path.join(output, 'offline'))
    await fs.cp(source, path.join(output, 'offline', target), { recursive: true })
    return output
  }
  catch (error) {
    await fs.rm(output, { recursive: true, force: true })
    throw error
  }
}

module.exports = { exportRuntimePack }
if (require.main === module) {
  const [resources, output, platform, arch] = process.argv.slice(2)
  if (!resources || !output) {
    console.error('用法：node desktop/scripts/runtime-pack.cjs <资源目录> <新输出目录> [平台] [架构]')
    process.exitCode = 1
  }
  else exportRuntimePack(resources, output, platform, arch).then(console.log).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
