import type { ResolvedSlidevOptions } from '@slidev/types'
import type { Plugin } from 'vite'
import { join, relative } from 'node:path'
import { buildCatalog } from './catalog'
import { readPalette } from './palette'
import { assetRoot, replaceAsset, saveAsset } from './assets'
import { assetInventory } from './asset-references'
import { readFontCSS, saveFont, loadFontCSS } from './fonts'
import { FONT_CSS_PATH } from '../shared/fonts'
import { readWorkspaceContext } from './workspace'
import { applyDeckAction } from './deck'
import { applyDeckRecovery, deckRecoveryState } from './deck-recovery'
import { applySlideWrite } from './slide-write'
import { exportProject, readProject, syncProjectGuides } from './project'
import { StudioError, studioErrorResponse } from '../shared/errors'

const VIRTUAL_CATALOG = 'virtual:slidev-studio/catalog'
const RESOLVED_CATALOG = `\0${VIRTUAL_CATALOG}`
const VIRTUAL_FONTS = 'virtual:slidev-studio/fonts.css'
const RESOLVED_FONTS = `\0${VIRTUAL_FONTS}`
const API_PREFIX = '/@studio/'
const STUDIO_BLOCK_REQUEST = /[?&]vue&type=studio\b/

/**
 * The node half of Studio.
 *
 * It publishes the component/layout catalog as a virtual module (so palette
 * previews import the real components, lazily), and serves the small dev API
 * used for the edits Slidev's own endpoint cannot express: adding, removing,
 * reordering slides and writing assets into `public/`.
 *
 * Editing routes and the catalog are dev-only. Project font CSS also loads
 * in production so ordinary builds keep the authored typography.
 */
export function studioPlugin(options: ResolvedSlidevOptions): Plugin {

  const isDev = options.mode === 'dev' && options.data.config.editor !== false
  const config = studioConfig(options)

  // Handed to `studioMarkdownSetup`, which runs from the merged Vite config and
  // has no other way to learn what the deck asked for.
  // Off outside dev: the annotations exist so the editor can trace an element
  // back to its Markdown, and a built deck has no editor. Leaving them on put
  // `data-studio-src="0,1"` line references into published HTML.
  ;(globalThis as any).__SLIDEV_STUDIO_ANNOTATE__ = isDev ? (config.annotate ?? 'all') : 'off'

  return {
    name: 'slidev-studio',
    // Ahead of the Vue plugin, so the `<studio>` block below is claimed before
    // it is handed on as JavaScript.
    enforce: 'pre',

    resolveId(id) {
      if (id === VIRTUAL_FONTS) return RESOLVED_FONTS
      if (id === VIRTUAL_CATALOG)
        return RESOLVED_CATALOG
      return null
    },

    async load(id) {
      if (id === RESOLVED_FONTS) return loadFontCSS(options)
      // A component's metadata lives in a `<studio>` block, which keeps an SFC
      // looking like an SFC to editors. Vue emits an import for every custom
      // block it does not recognise and expects a plugin to answer it; without
      // this the YAML would reach the browser as source and fail to parse.
      if (STUDIO_BLOCK_REQUEST.test(id))
        return 'export default {}'

      if (id !== RESOLVED_CATALOG)
        return null
      if (!isDev)
        return 'export const components = []\nexport const layouts = []\nexport const palette = []\nexport const config = {}\nexport const enabled = false\n'
      return renderCatalogModule(options)
    },

    handleHotUpdate: {
      order: 'post',
      handler({ modules, server, timestamp }) {
        // Slidev includes the numbered facades when a slot is added again, but
        // the compiled Markdown and frontmatter behind that slot can still be cached.
        if (!isDev || !modules.some(mod => mod.id === '/@slidev/slides')) return
        const no = options.data.slides.length
        const file = options.data.slides[no - 1]?.source.filepath
        if (!file) return
        return modules.filter(mod => {
          if (mod.id !== `/@slidev/slides/${no}/md` && mod.id !== `/@slidev/slides/${no}/frontmatter`) return true
          const kind = mod.id.split('/').pop()
          const source = server.moduleGraph.getModuleById(`${file}__slidev_${no}.${kind}`)
          if (source) server.moduleGraph.invalidateModule(source, undefined, timestamp, true)
          // An orphan from a deleted page has no live HMR consumer. The new
          // slide table will import it again; broadcasting it triggers a full reload.
          server.moduleGraph.invalidateModule(mod, undefined, timestamp, true)
          return mod.importers.size > 0
        })
      },
    },

    configureServer(server) {
      if (!isDev)
        return

      const invalidateFonts = () => {
        const mod = server.moduleGraph.getModuleById(RESOLVED_FONTS)
        if (mod) server.moduleGraph.invalidateModule(mod)
      }

      // `markdownSetup` is a single slot: a project that defines its own wins
      // over the addon's, which silently costs Studio its click-to-select.
      setTimeout(() => {
        if (!(globalThis as any).__SLIDEV_STUDIO_MARKDOWN__) {
          server.config.logger.warn(
            '[slidev-studio] Markdown source annotations are not installed. '
            + 'Your project defines `slidev.markdown.markdownSetup`, which replaces the addon\'s. '
            + 'Call `studioMarkdownSetup(md)` from it to restore click-to-select.',
          )
        }
      }, 2000)

      server.middlewares.use(async (req, res, next) => {
        const prefix = options.base || '/'
        const url = req.url?.startsWith(prefix) ? '/' + req.url.slice(prefix.length).split('?')[0] : undefined
        if (!url?.startsWith(API_PREFIX))
          return next()

        const route = url.slice(API_PREFIX.length)
        try {
          if (route === 'project.zip' && req.method === 'GET') {
            const { filename, data } = await exportProject(options)
            const encoded = encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/zip')
            res.setHeader('Content-Disposition', `attachment; filename="slidev-project.zip"; filename*=UTF-8''${encoded}`)
            res.setHeader('Cache-Control', 'no-store')
            res.end(data)
            return
          }
          let result
          if (route === 'slide' && req.method === 'POST') {
            result = await applySlideWrite(options, await readJson(req))
          }
          else if (route === 'deck/recovery' && req.method === 'POST') {
            result = await applyDeckRecovery(options, await readJson(req))
          }
          else if (route === 'deck/recovery' && req.method === 'GET') {
            res.setHeader('Cache-Control', 'no-store')
            result = deckRecoveryState(options)
          }
          else if (route === 'deck' && req.method === 'POST') {
            const action = await readJson(req)
            result = await applyDeckAction(options, action)
            if (action.action !== 'insert')
              setTimeout(() => server.hot.send({ type: 'full-reload' }), 150)
          }
          else {
            result = await handle(route, req.method ?? 'GET', req, options)
          }
          if (result === undefined)
            return next()
          if (route === 'fonts' && req.method === 'POST') invalidateFonts()

          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json')
          if (route === 'project') res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify(result))
        }
        catch (error: any) {
          res.statusCode = error instanceof StudioError && (error.code === 'sourceConflict' || error.code === 'assetChanged') ? 409 : 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify(studioErrorResponse(error)))
        }
      })

      // Keep the palette in sync while the user is writing components.
      const componentDirs = [
        ...options.roots.map(root => join(root, 'components')),
        ...options.roots.map(root => join(root, 'layouts')),
      ]
      server.watcher.on('all', (_event, file) => {
        if (relative(assetRoot(options), file).replace(/\\/g, '/') === FONT_CSS_PATH) {
          invalidateFonts()
          return
        }
        if (!componentDirs.some(dir => !relative(dir, file).startsWith('..')))
          return
        const mod = server.moduleGraph.getModuleById(RESOLVED_CATALOG)
        if (mod) {
          server.moduleGraph.invalidateModule(mod)
          server.hot.send({ type: 'full-reload' })
        }
      })
    },
  }
}

async function handle(route: string, method: string, req: any, options: ResolvedSlidevOptions) {
  if (route === 'project' && method === 'GET')
    return await readProject(options)

  if (route === 'project/guides' && method === 'POST')
    return await syncProjectGuides(options)

  if (route === 'catalog' && method === 'GET')
    return { ...await buildCatalog(options), palette: await readPalette(options) }

  if (route === 'assets' && method === 'GET')
    return await assetInventory(options)

  if (route === 'assets' && method === 'POST')
    return await saveAsset(options, await readJson(req))

  if (route === 'assets/replace' && method === 'POST')
    return await replaceAsset(options, await readJson(req))

  if (route === 'fonts' && method === 'GET')
    return { css: await readFontCSS(options) }

  if (route === 'fonts' && method === 'POST')
    return await saveFont(options, await readJson(req))

  return undefined
}

async function readJson(req: any) {
  const chunks: Buffer[] = []
  for await (const chunk of req)
    chunks.push(chunk)
  const body = Buffer.concat(chunks).toString('utf-8')
  return body ? JSON.parse(body) : {}
}

/**
 * Emits the catalog as a module rather than JSON so each entry can carry a
 * real dynamic import of its component. Palette previews then render the
 * genuine component instead of a screenshot.
 */
/** Options a deck sets under `studio:` in its headmatter. */
export interface StudioConfig {
  /** How much of the rendered slide carries source annotations. */
  annotate?: 'all' | 'html' | 'off'
  /** Component names to keep out of the palette. */
  hideComponents?: string[]
}

export function studioConfig(options: ResolvedSlidevOptions): StudioConfig {
  return ((options.data.config as any).studio ?? {}) as StudioConfig
}

async function renderCatalogModule(options: ResolvedSlidevOptions) {
  const catalog = await buildCatalog(options)
  const palette = await readPalette(options)
  const config = { ...studioConfig(options), workspace: readWorkspaceContext() }

  const componentLoaders = catalog.components
    .filter(c => !c.hidden && c.previewable)
    .map(c => `  ${JSON.stringify(c.name)}: () => import(${JSON.stringify(toFsUrl(c.file))}),`)
    .join('\n')

  const sourceLoaders = catalog.components
    .filter(c => c.file.endsWith('.vue'))
    .map(c => `  ${JSON.stringify(c.name)}: () => import(${JSON.stringify(toFsUrl(c.file) + '?raw')}),`)
    .join('\n')

  const layoutLoaders = catalog.layouts
    .map(l => `  ${JSON.stringify(l.name)}: () => import(${JSON.stringify(toFsUrl(l.file))}),`)
    .join('\n')

  return [
    `const componentLoaders = {\n${componentLoaders}\n}`,
    `const sourceLoaders = {\n${sourceLoaders}\n}`,
    `const layoutLoaders = {\n${layoutLoaders}\n}`,
    `export const components = ${JSON.stringify(catalog.components)}.map(c => ({ ...c, load: componentLoaders[c.name], loadSource: sourceLoaders[c.name] }))`,
    `export const layouts = ${JSON.stringify(catalog.layouts)}.map(l => ({ ...l, load: layoutLoaders[l.name] }))`,
    `export const palette = ${JSON.stringify(palette)}`,
    `export const config = ${JSON.stringify(config)}`,
    `export const enabled = true`,
  ].join('\n\n')
}

/** Vite serves files outside the project root through the `/@fs/` prefix. */
function toFsUrl(path: string) {
  return `/@fs/${path.replace(/\\/g, '/').replace(/^\//, '')}`
}
