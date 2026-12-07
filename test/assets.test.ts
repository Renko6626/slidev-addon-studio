import type { ResolvedSlidevOptions } from '@slidev/types'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { listAssets, replaceAsset, saveAsset } from '../node/assets'
import { assetInventory } from '../node/asset-references'
import { splitDeck } from '../node/slide-source'
import { assetSnippet } from '../client/md/insert'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

it('stores native audio, video and additional image formats without converting their bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-media-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const data = Buffer.from('original asset bytes')
  for (const [name, kind] of [['音乐.mp3', 'audio'], ['旁白.m4a', 'audio'], ['片头.webm', 'video'], ['动画.apng', 'image'], ['照片.jfif', 'image'], ['图标.ico', 'image'], ['位图.bmp', 'image']] as const) {
    const saved = await saveAsset(options, { name, data: data.toString('base64') })
    expect(saved.kind).toBe(kind)
    expect(await readFile(join(root, 'public', name))).toEqual(data)
  }
  expect((await listAssets(options)).map(asset => asset.kind).sort()).toEqual(['audio', 'audio', 'image', 'image', 'image', 'image', 'video'])
})

it('accepts media above the image limit while keeping the image limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-media-size-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const data = Buffer.alloc(33 * 1024 * 1024).toString('base64')
  const asset = await saveAsset(options, { name: 'intro.mp4', data })
  expect(asset.size).toBe(33 * 1024 * 1024)
  await expect(saveAsset(options, { name: 'poster.png', data })).rejects.toMatchObject({ code: 'assetTooLarge', params: { size: 32 } })
  const image = await saveAsset(options, { name: 'poster.png', data: 'aW1hZ2U=' })
  await expect(replaceAsset(options, { url: image.url, revision: image.revision, name: 'new.png', data })).rejects.toMatchObject({ code: 'assetTooLarge', params: { size: 32 } })
  await expect(saveAsset(options, { name: 'photo.heic', data: '' })).rejects.toMatchObject({ code: 'unsupportedAssetType' })
})

it('inserts media using an editable player with playback opt-in', () => {
  expect(assetSnippet({ kind: 'audio', name: '音乐.mp3', url: '/music.mp3', size: 12 })).toBe('<StudioMedia kind="audio" src="/music.mp3" />')
  expect(assetSnippet({ kind: 'video', name: 'intro.mp4', url: '/intro.mp4', size: 12 })).toBe('<StudioMedia kind="video" src="/intro.mp4" />')
})

it('preserves Chinese filenames and adds collision suffixes before the extension', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const data = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const saved = []
  for (const name of ['活动海报.jpg', '活动海报.JPG', '活动海报.jpg'])
    saved.push(await saveAsset(options, { name, data: data.toString('base64') }))

  expect(saved.map(asset => asset.name)).toEqual(['活动海报.jpg', '活动海报-1.jpg', '活动海报-2.jpg'])
  expect(saved.map(asset => decodeURIComponent(asset.url))).toEqual(['/活动海报.jpg', '/活动海报-1.jpg', '/活动海报-2.jpg'])
  expect((await listAssets(options)).map(asset => asset.url).sort()).toEqual(saved.map(asset => asset.url).sort())
  for (const asset of saved)
    expect(await readFile(join(root, 'public', asset.name))).toEqual(data)
})

it('preserves an ordinary filename and adds collision suffixes before its extension', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const payload = { name: 'Photo.JPG', data: Buffer.from('image').toString('base64') }
  expect((await saveAsset(options, payload)).name).toBe('Photo.jpg')
  expect((await saveAsset(options, payload)).name).toBe('Photo-1.jpg')
})

it('encodes readable Unicode names and replaces unsupported URL delimiters', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const asset = await saveAsset(options, { name: '活动 #100%（最终版）.SVG', data: Buffer.from('<svg />').toString('base64'), dir: 'photos' })
  expect(asset.name).toBe('活动 -100-（最终版）.svg')
  expect(asset.url).toBe('/photos/%E6%B4%BB%E5%8A%A8%20-100-%EF%BC%88%E6%9C%80%E7%BB%88%E7%89%88%EF%BC%89.svg')
  expect(await listAssets(options)).toEqual([asset])
  expect(await readFile(join(root, 'public', 'photos', asset.name), 'utf8')).toBe('<svg />')
})

it('cleans Windows-invalid names while keeping the validated extension', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-assets-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const saved = []
  for (const name of ['活动:海报?.jpg', '海报 .jpg', 'CON.jpg', '   .jpg'])
    saved.push((await saveAsset(options, { name, data: '' })).name)
  expect(saved).toEqual(['活动-海报-.jpg', '海报.jpg', 'asset-CON.jpg', 'asset.jpg'])
})


it('finds static references across visible, hidden and imported Markdown, with normalized public base URLs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-asset-inventory-'))
  directories.push(root)
  const options = { userRoot: root, base: '/talk/', roots: [] } as unknown as ResolvedSlidevOptions
  const image = await saveAsset(options, { name: '山 (1).png', data: 'aW1hZ2U=', dir: 'photos' })
  const audio = await saveAsset(options, { name: 'sound.wav', data: 'c291bmQ=' })
  await writeFile(join(root, 'bundled.png'), 'image')
  const files = [
    { filepath: join(root, 'slides.md'), raw: `---
background: /talk${image.url}
---

![Image](/talk${image.url}?v=2)
<StudioMedia src="${audio.url}" kind="audio" />
<img :src="dynamic" />
<img :src="'/bound.png'" /><StudioImage :image-src="&quot;${image.url}&quot;" /><img :src="$withBase('${image.url}')" />
<img src="https://example.test/outside.png" />
<img src="/missing.png" />
<img src="./bundled.png" /><img srcset="${image.url} 1x, /srcset-missing.png 2x" />
<!-- <img src="/comment.png" /> -->
\`\`\`html
<img src="/code.png" />
\`\`\`

---
hide: true
---

<img image-src="${audio.url}" />
<div style="background: url('/hidden.png')"></div>
` },
    { filepath: join(root, 'chapter.md'), raw: `<GuestSpotlight
  image-src="${image.url}" />
![missing](/import-missing.svg)
` },
  ].map(file => ({ ...file, slides: splitDeck(file.raw).slides.map(slide => ({ ...slide, filepath: file.filepath })) }))
  options.data = { markdownFiles: Object.fromEntries(files.map(file => [file.filepath, file])), slides: [
    { source: files[0].slides[0] },
    { source: files[1].slides[0] },
  ] } as unknown as ResolvedSlidevOptions['data']
  const inventory = await assetInventory(options)
  expect(inventory.assets.find(asset => asset.url === image.url)?.references).toEqual([
    { file: 'slides.md', line: 2, pages: [1] },
    { file: 'slides.md', line: 5, pages: [1] },
    { file: 'slides.md', line: 8, pages: [1] },
    { file: 'slides.md', line: 11, pages: [1] },
    { file: 'chapter.md', line: 2, pages: [2] },
  ])
  expect(inventory.assets.find(asset => asset.url === audio.url)?.references).toEqual([
    { file: 'slides.md', line: 6, pages: [1] },
    { file: 'slides.md', line: 21, pages: [] },
  ])
  expect(inventory.projectAssets).toEqual([{ path: 'bundled.png', references: [{ file: 'slides.md', line: 11, pages: [1] }] }])
  expect(inventory.missing).toEqual([
    { url: '/bound.png', references: [{ file: 'slides.md', line: 8, pages: [1] }] },
    { url: '/hidden.png', references: [{ file: 'slides.md', line: 22, pages: [] }] },
    { url: '/import-missing.svg', references: [{ file: 'chapter.md', line: 3, pages: [2] }] },
    { url: '/missing.png', references: [{ file: 'slides.md', line: 10, pages: [1] }] },
    { url: '/srcset-missing.png', references: [{ file: 'slides.md', line: 11, pages: [1] }] },
  ])
})

it('atomically replaces a regular public asset at its original URL and rejects stale or invalid replacements', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-asset-replace-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const original = await saveAsset(options, { name: 'original.png', data: 'b2xk', dir: 'photos' })
  const file = join(root, 'public', 'photos', original.name)
  await chmod(file, 0o664)
  const [asset] = await listAssets(options)
  const payload = { url: asset.url, revision: asset.revision, name: 'new.PNG', data: 'bmV3' }
  const replaced = await replaceAsset(options, payload)
  expect(replaced.url).toBe(asset.url)
  expect(replaced.revision).not.toBe(asset.revision)
  expect(await readFile(file, 'utf8')).toBe('new')
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o664)
  await expect(replaceAsset(options, payload)).rejects.toMatchObject({ code: 'assetChanged' })
  await expect(replaceAsset(options, { ...payload, revision: replaced.revision, name: 'wrong.jpg' })).rejects.toMatchObject({ code: 'assetTypeMismatch' })
  await expect(replaceAsset(options, { ...payload, revision: replaced.revision, data: 'invalid!' })).rejects.toMatchObject({ code: 'assetInvalidData' })
  expect(await listAssets(options)).toEqual([replaced])
})

it('does not traverse linked files or directories during asset replacement or upload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-asset-linked-'))
  directories.push(root)
  const options = { userRoot: root } as ResolvedSlidevOptions
  const asset = await saveAsset(options, { name: 'original.png', data: 'b2xk' })
  const outside = join(root, 'other')
  await mkdir(outside)
  await writeFile(join(outside, 'image.png'), 'outside')
  await symlink(outside, join(root, 'public', 'linked'), 'dir')
  await symlink(join(outside, 'image.png'), join(root, 'public', 'linked-file.png'), 'file')
  expect(await listAssets(options)).toEqual([asset])
  const payload = { revision: asset.revision, name: 'new.png', data: 'bmV3' }
  await expect(replaceAsset(options, { ...payload, url: '/linked/image.png' })).rejects.toMatchObject({ code: 'assetUnsafePath' })
  await expect(replaceAsset(options, { ...payload, url: '/linked-file.png' })).rejects.toMatchObject({ code: 'assetUnsafePath' })
  await expect(saveAsset(options, { ...payload, dir: 'linked' })).rejects.toMatchObject({ code: 'assetUnsafePath' })
  expect(await readFile(join(outside, 'image.png'), 'utf8')).toBe('outside')
})


it('inventories reference-style Markdown and existing non-public media beside imported source files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-asset-references-'))
  directories.push(root)
  const dir = join(root, 'chapter')
  await mkdir(dir)
  await writeFile(join(dir, 'portrait.png'), 'image')
  const options = { userRoot: root, base: '/talk/', roots: [] } as unknown as ResolvedSlidevOptions
  const image = await saveAsset(options, { name: 'public.jpg', data: 'aW1hZ2U=' })
  const file = { filepath: join(dir, 'slides.md'), raw: `![Imported portrait][ Portrait  Image ]
[Portrait image][portrait image]
![Public][]
![public]
![Missing][notthere]
<img src="/chapter/portrait.png" />

[portrait image]: ./portrait.png "Title"
[public]: ${image.url}
[notthere]: <../missing image.png>
[unused]: /unused.png
` }
  const slides = splitDeck(file.raw).slides.map(slide => ({ ...slide, filepath: file.filepath }))
  const hidden = { filepath: join(root, 'hidden.md'), index: 0, start: 4, contentStart: 4, frontmatterStyle: 'yaml',
    raw: '\n```yaml\nbackground: /cover.webp\nhide: true\n```\n\nHidden' }
  options.data = { markdownFiles: { [file.filepath]: { ...file, slides }, [hidden.filepath]: { slides: [hidden] } }, slides: [{ source: slides[0] }] } as unknown as ResolvedSlidevOptions['data']
  const inventory = await assetInventory(options)
  const location = (line: number) => ({ file: 'chapter/slides.md', line, pages: [1] })
  expect(inventory.projectAssets).toEqual([{ path: 'chapter/portrait.png', references: [location(1), location(2), location(6)] }])
  expect(inventory.assets[0].references).toEqual([location(3), location(4)])
  expect(inventory.missing).toEqual([
    { url: '/cover.webp', references: [{ file: 'hidden.md', line: 7, pages: [] }] },
    { url: 'missing image.png', references: [location(5)] },
  ])
})
