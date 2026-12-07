const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { readDesktopRelease } = require('../desktop/client-release.cjs')

const root = path.resolve(__dirname, '..')
const repository = 'Renko6626/slidev-addon-studio'
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function validateVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? ''))
    throw new Error('版本号必须使用 X.Y.Z，例如 0.6.0。')
}

function setVersion(projectRoot, target, version) {
  if (!['studio', 'desktop'].includes(target)) throw new Error('请选择 studio 或 desktop 版本。')
  validateVersion(version)
  const file = path.join(projectRoot, target === 'studio' ? 'package.json' : 'desktop/package.json')
  if (target === 'studio') {
    const examplePath = path.join(projectRoot, 'examples/human-agent/package.json')
    const example = readJson(examplePath)
    example.devDependencies['slidev-addon-studio'] = `npm:@renko_1055/slidev-addon-studio@${version}`
    writeJson(examplePath, example)
  }
  else {
    const tauri = path.join(projectRoot, 'desktop/src-tauri')
    const config = path.join(tauri, 'tauri.conf.json')
    writeJson(config, { ...readJson(config), version })
    for (const [name, pattern] of [['Cargo.toml', /^(version = ")[^"]+(")$/m], ['Cargo.lock', /(name = "slidev-studio"\nversion = ")[^"]+(")/]]) {
      const file = path.join(tauri, name)
      const source = fs.readFileSync(file, 'utf8')
      if (!pattern.test(source)) throw new Error(`无法读取 ${name} 中的客户端版本。`)
      fs.writeFileSync(file, source.replace(pattern, (_, before, after) => before + version + after))
    }
  }
  writeJson(file, { ...readJson(file), version })
}

function releaseInfo(projectRoot) {
  const studioVersion = readJson(path.join(projectRoot, 'package.json')).version
  const desktopVersion = readJson(path.join(projectRoot, 'desktop/package.json')).version
  validateVersion(studioVersion)
  validateVersion(desktopVersion)
  const directory = path.resolve(projectRoot, '../release/studio', desktopVersion)
  const installerName = `Slidev-Studio-Tauri-${desktopVersion}-x64-setup.exe`
  const zipName = `Slidev-Studio-Tauri-${desktopVersion}-win32-x64-online.zip`
  return {
    projectRoot, studioVersion, desktopVersion, directory,
    sourceInstaller: path.join(projectRoot, 'desktop/out', installerName),
    sourceZip: path.join(projectRoot, 'desktop/out', zipName),
    sourceAddon: path.join(projectRoot, 'desktop/resources/studio-resources/slidev-addon-studio.tgz'),
    installer: path.join(directory, installerName),
    zip: path.join(directory, zipName),
    addon: path.join(directory, `slidev-addon-studio-${studioVersion}.tgz`),
    checksums: path.join(directory, 'SHA256SUMS.txt'),
  }
}

const artifacts = info => [info.installer, info.zip, info.addon]
const checksumText = info => artifacts(info).map(file => `${sha256(file)}  ${path.basename(file)}\n`).join('')

function collectArtifacts(info) {
  fs.mkdirSync(path.dirname(info.directory), { recursive: true })
  // An existing version is immutable; never overwrite a released archive.
  fs.mkdirSync(info.directory)
  try {
    for (const [source, destination] of [[info.sourceInstaller, info.installer], [info.sourceZip, info.zip], [info.sourceAddon, info.addon]])
      fs.copyFileSync(source, destination)
    fs.writeFileSync(info.checksums, checksumText(info))
  }
  catch (error) {
    fs.rmSync(info.directory, { recursive: true, force: true })
    throw error
  }
}

function run(command, args, cwd = root, spawn = spawnSync) {
  const result = spawn(command, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(command)} 执行失败（退出码 ${result.status ?? result.signal}）。`)
}

function build(info, dryRun) {
  readDesktopRelease(info.projectRoot)
  if (dryRun) {
    console.log(`桌面版本：${info.desktopVersion}\n随附 Studio：${info.studioVersion}（npm 精确版本）\nnode desktop/scripts/build.cjs\n输出：${info.directory}\n归档：${[...artifacts(info), info.checksums].map(file => path.basename(file)).join('、')}`)
    return
  }
  if (fs.existsSync(info.directory)) throw new Error('该版本归档已存在，请使用新版本号。')
  run(process.execPath, [path.join(info.projectRoot, 'desktop/scripts/build.cjs')], info.projectRoot)
  collectArtifacts(info)
  console.log(`打包完成：${info.directory}`)
}

function publish(info, dryRun, spawn = spawnSync, prerelease = false) {
  readDesktopRelease(info.projectRoot)
  if (fs.readFileSync(info.checksums, 'utf8') !== checksumText(info))
    throw new Error('产物与校验表不一致，请重新打包后再发布。')
  const tag = `desktop-v${info.desktopVersion}`
  const notes = path.join(info.projectRoot, 'docs/releases', `desktop-${info.desktopVersion}.md`)
  const files = [...artifacts(info), info.checksums]
  const args = ['release', 'create', tag, ...files, '--repo', repository,
    '--verify-tag', '--title', `Desktop ${info.desktopVersion}`, '--notes-file', notes,
    ...(prerelease ? ['--prerelease', '--latest=false'] : ['--latest'])]
  if (dryRun) {
    console.log('只预览，不联网、不推送标签、不上传文件。\ngh', ...args)
    return
  }
  // gh create refuses an existing release; no --clobber or implicit replacement.
  run('gh', args, info.projectRoot, spawn)
}

function main(args) {
  if (!args.length || args.includes('--help')) {
    console.log('用法：\n  pnpm release:version studio|desktop X.Y.Z\n  pnpm release:build [--dry-run]\n  pnpm release:publish [--prerelease] [--dry-run]\n\n正式构建使用已发布的 Studio；发布需要已推送的桌面标签，默认 Stable / Latest，不覆盖已有发行。')
    return
  }
  const [command, ...flags] = args
  if (command === 'version') {
    if (flags.length !== 2) throw new Error('用法：pnpm release:version studio|desktop X.Y.Z')
    setVersion(root, flags[0], flags[1])
    console.log(`${flags[0]} 版本已设为 ${flags[1]}，未提交或创建标签。`)
    return
  }
  if (!['build', 'publish'].includes(command) || flags.some(flag => !['--dry-run', ...(command === 'publish' ? ['--prerelease'] : [])].includes(flag)))
    throw new Error('未知命令或参数。运行 node scripts/release.cjs --help 查看用法。')
  const info = releaseInfo(root)
  if (command === 'build') build(info, flags.includes('--dry-run'))
  else publish(info, flags.includes('--dry-run'), spawnSync, flags.includes('--prerelease'))
}

module.exports = { releaseInfo, setVersion, collectArtifacts, publish }
if (require.main === module) {
  try { main(process.argv.slice(2)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
