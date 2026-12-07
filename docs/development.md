# Development and configuration

[Back to documentation](README.md)

Read [product positioning and constraints](overall.md) before changing behavior or
module boundaries. This project supports one person and an external coding agent
working in rounds on the same portable Slidev project.

## Development

```bash
pnpm install
pnpm play        # the playground deck in playground/
pnpm test        # source, runtime and component checks
pnpm typecheck
```

An optional service QA test edits slides over HTTP and checks compilation. It is
skipped unless `STUDIO_QA_URL` is set. Only point it at a disposable deck prepared
for that test; it writes real slide files. It is separate from browser interaction
validation and is not required for ordinary documentation or layout changes:

```bash
# Start your prepared disposable QA deck on port 3060 first.
STUDIO_QA_URL=http://localhost:3060 pnpm test
```

The Markdown rewriting lives in `client/md/` and `node/slide-source.ts` as pure
functions with no DOM or Vue involved, which is where the tests are aimed.
Anything that changes a user's file should be provable at that level first.

To try it against a real deck, link it in:

```bash
pnpm add -D "link:../slidev-addon-studio"
```

`link:` rather than `file:`, so edits reach the running dev server instead of
being copied once at install time.

## Configuration

All optional, under `studio` in the headmatter:

```yaml
---
studio:
  annotate: all         # all | html | off
  hideComponents:
    - InternalThing
---
```

`annotate` controls how much of the rendered slide carries the source
annotations Studio needs to trace a click back to Markdown:

- `all` (default): HTML elements and Vue components
- `html`: HTML elements only. Use this if a fragment-root component logs
  "extraneous non-props attributes" warnings in your console
- `off`: Markdown blocks only

Studio also respects Slidev's own `editor: false`, which disables it completely.

## How it works

Studio is an ordinary Slidev addon. It hooks into the parts of Slidev that are
already there:

| What it needs | How it gets it |
| --- | --- |
| Editor UI over the deck | `global-top.vue`, teleported to `body` |
| Toolbar button | `custom-nav-controls.vue` |
| Keyboard shortcuts | `setup/shortcuts.ts` |
| Writing to the `.md` | Slidev supplies the page/source snapshot. Studio posts the snapshot and the edit to its dev-only `@studio/slide` endpoint, which checks disk before replacing the file. |
| Changing frontmatter | The same guarded write carries the raw YAML edit and any remaining structured keys together; HMR reloads the committed file. |
| Free positioning | Slidev's `v-drag` format; Studio's transform gizmo handles editing |
| Component and layout catalog | `setup/vite-plugins.ts`, which receives the fully resolved options including every theme and addon root |
| Adding and reordering slides | A small dev-only API in the addon's own Vite plugin, since Slidev's endpoint only patches slides in place |
| Tracing a click to its source | A markdown-it plugin that stamps each block with the line range it came from |

That last one is a hint, not a contract. A custom `setup/transformers.ts` can
move lines before markdown-it sees them, so the client re-checks every range
against the real Markdown and finds the block again by its content when the
range does not match. If it cannot be sure, it refuses to edit and says so.
Editing the wrong lines is the one failure that would cost you a deck, and it is
worth being dull about.


## Interface language

The UI follows the browser initially and remembers the title-bar language choice
under `slidev-studio:locale`. English and Simplified Chinese messages live in
`client/i18n/en.ts` and `client/i18n/zh-CN.ts`; add matching keys and use whole
parameterized messages rather than joining translated fragments.

Studio uses its own Vue I18n Composer, preserving the host project's plugin and
`$t`. Vue I18n remains pinned to 11.4.2 for the existing Node 20 compatibility.
Built-in component labels supplied by Studio are translated; authored content,
component names, prop keys and third-party descriptions keep their source form.
Known server validation errors have localized messages while their diagnostic
English text remains available.

## Mounted projects and assets

Studio's own API requests and asset URLs use Vite's `base`, including paths such
as `/edit/<workspace>/`. HTML editing removes the mount prefix when saving media
URLs, keeping references relative to the project's public root.

`SLIDEV_STUDIO_ASSET_DIR` optionally chooses an upload subdirectory inside
`public/`; an empty value uses `public/` itself. These adaptations are part of the
fork and do not require a workbench service. Workbench repositories may have
separate Slidev adaptations; upgrading their pinned dependencies is outside an
addon source merge.

## Current modules

| Area | Files |
| --- | --- |
| Workspace, ribbon and panes | `client/ui/StudioRoot.vue`, `StudioToolbar.vue`, `StudioDock.vue`, `StudioLibrary.vue`, `StudioNotes.vue` |
| Selection events and target lookup | `client/composables/useSelection.ts`, `client/selection-target.ts` |
| Selection rebinding after source changes | `client/composables/useSelectionRebind.ts` |
| Canvas and transforms | `client/composables/useSlideCanvas.ts`, `useTransformGizmo.ts` |
| Shared catalog types and HTML scanning | `shared/catalog.ts`, `shared/html-scan.ts`; client catalog types add browser-only loaders |
| Text boxes and pictures | `client/md/elements.ts`, `useElementProperties.ts`, `useImageInsertion.ts`, element field components |
| Component field declarations and writes | `shared/catalog.ts`, `node/metadata.ts`, `client/md/component-fields.ts`, `client/component-fields.ts` |
| Object clipboard | `client/md/clipboard.ts`, `client/composables/useObjectClipboard.ts` |
| Source writes and history | `client/composables/useSlideSource.ts`, `client/actions.ts` |
| Catalog, pages and assets | `node/`, `client/composables/useDeckApi.ts` |
| Project info, archive and File page | `node/project.ts`, `shared/project.ts`, `client/composables/useProject.ts`, `client/ui/StudioFile.vue` |
| Read-only source and page information | `client/source-context.ts`, `client/ui/panels/PanelSource.vue`; existing Slidev info, catalog and project API |
| Native project management | `desktop/project-management.cjs`, assembled by `desktop/main.cjs`; independent menu, existing log and explicit reload/home confirmation |
| Desktop web playback export | `desktop/web-playback.cjs` builds and archives; `desktop/playback.cjs` verifies bundled resources; `desktop/scripts/prepare-playback.cjs` prepares fixed miniserve resources |
| Explicit save and write status | `client/project-save.ts`, exposed apply methods on `InlineEditor.vue` and `StudioNotes.vue` |
| App runtime and preview isolation | `runtime/app.ts`, `runtime/preview.ts`, `runtime/composables/`, `setup/main.ts`, `setup/root.ts` |
| Quiz state and public API | `runtime/stores/quiz.ts`, `runtime/interactions.ts`, `runtime/index.ts`, `shared/quiz.ts` |
| Presentation drag adapter | `node/presentation-drag.ts`, installed by `setup/vite-plugins.ts` |
| Interface translations | `client/i18n/en.ts`, `client/i18n/zh-CN.ts` |
| Text box layout | `client/md/elements.ts`, `client/ui/parts/TextBoxFields.vue`; ordinary root CSS, content div and existing `v-drag` dimensions |
| Project fonts | `node/fonts.ts`, `shared/fonts.ts`, `client/fonts.ts`, `client/ui/parts/FontPicker.vue`; standard font files/CSS, existing dev API and Vite virtual CSS |

Keep source edits inspectable. New basic elements use ordinary HTML plus
`v-drag`; images remain file references under `public/`. Studio's editing UI is
dev-only, while authored content continues to render in production builds.

Text box layout edits add a single `data-studio-text-content` div inside the
existing marked root. The root is a column flex container with border-box sizing;
the content remains one non-shrinking item so inline formatting and paragraphs
stay together. Text reads/writes unwrap and retain this div; Tiptap mounts inside
it. `v-drag` height stays `NaN` for automatic height or numeric for fixed size.
Ordinary text edits do not change the root's dimensions or padding.

`GET <base>@studio/fonts` returns `{ css }`; POST accepts
`{ name, data, family, weight, style }`, where data uses the existing base64
upload format, weight is 1–1000 and style is `normal` or `italic`. Registration
appends standard `@font-face` CSS with relative file URLs to
`public/fonts/studio-fonts.css`. The CSS is the registry; no JSON font database
or parser dependency is added. File naming and size limits reuse the existing
public asset writer; fonts remain outside the image/audio/video asset palette.

The Vite plugin exposes the registry as `virtual:slidev-studio/fonts.css`,
imported by the addon's presentation entry in dev and production. Vite applies
the configured base to public font URLs. Missing registration yields empty CSS.
Import validates a `FontFace`, writes files via
the tracked project write API, then uses the loaded face immediately. The picker
reads the same CSS through CSSOM and rebases preview URLs against its stylesheet
location. The ordinary public directory supplies both source and web exports.
The picker reads installed family names through Local Font Access when supported
and permitted, otherwise showing local candidates; these selections save a
family name, not a font file. Only the font stylesheet loader operates in
production; the write API and picker remain editor-only. External fonts and Slidev font configuration are preserved.

## Verification

The dev-only project endpoints are `GET <base>@studio/project` (read-only file
tree) and `GET <base>@studio/project.zip` (ZIP response with an attachment name).
They use the nearest parent package directory of the entry, not the monorepo
workspace root. File traversal excludes dependencies, Git metadata, build output,
caches and local credentials; source symlinks and external Markdown imports fail
export with a coded, localized path message. JSZip 3.10.1 was already present in
the dependency tree and is now a direct runtime dependency. Archives are generated
in memory for the current small-project workflow.

The save tracker observes existing writes without queuing or retrying requests.
Explicit save applies the mounted inline editor and notes through their existing
write paths, then awaits pending writes. Slide writes check HTTP status before
updating the local Slidev cache. ZIP download stops when applying or saving fails.
Project selection and creation remain host responsibilities. The optional desktop
bridge is declared in `client/project-host.ts`; `StudioRoot` exposes only saving
to the main process, and the File page calls fixed project actions. `desktop/`
contains the Tauri 2 host, real Node helper, project operations and Windows
NSIS/portable ZIP build configuration; see [desktop development](../desktop/README.md). A normal
browser has no desktop bridge and retains the standalone File page.

Online workbenches can supply display-only `SLIDEV_STUDIO_WORKSPACE_CONTEXT`
JSON with `{ name, returnUrl }` when starting the project CLI. The existing
dev-only catalog exposes this as `config.workspace`; no persistent project
metadata, desktop bridge or cross-origin command channel is added. Return URLs
accept HTTP(S) without embedded credentials. Toolbar and File show the activity
and personal-draft scope. Returning applies the existing save hook first; it
does not sync, commit or submit a review. Production catalog remains empty, so
workspace navigation is excluded from static presentations.

The optional, parameterless `exportWebPlayback(): Promise<{ ok: boolean;
error?: string }>` host capability uses fixed IPC and the existing sender checks.
The native host chooses a ZIP path and runs the save bridge before building.
The exporter owns a separate child process, leaving the editing runtime running:

```text
<Node executable> <project>/node_modules/@slidev/cli/bin/slidev.mjs build <entry> --base / --without-notes --download false --out <temporary>/web
```

Its cwd is the project root and `NODE_ENV` is `production`. Output stays outside
the project; manifest, lockfiles and existing `dist` are retained. The temporary
directory is removed after success or failure, and confirmed app exit stops the
build process. JSZip packages `web/`, `start.cmd`, verified `miniserve.exe`,
`README.txt` and `licenses/miniserve-LICENSE.txt`; only then is the chosen ZIP
written. Errors use the existing project log and manual retry.

`desktop/playback/miniserve.json` pins the release URL and SHA-256. Desktop
preparation reuses verified cached bytes or downloads that release, copies the
launcher/readme/license, and includes them through the Tauri resource
directory. Both the installer and portable ZIP include the executable. Export only reads these
resources and never downloads a server; the addon npm package excludes desktop
files. See the [desktop guide](../desktop/README.md#网页播放包) for playback limits.

Run the checks relevant to the complete change:

```bash
pnpm test
pnpm typecheck
pnpm exec slidev build playground/custom-code.md --out /tmp/studio-custom-runtime-build
# When changing base-path or asset handling:
pnpm exec slidev build playground/slides.md --base /studio-preview/ --out /tmp/studio-base-build
```

`pnpm typecheck` checks the repository's TypeScript declarations and modules;
Vue template compilation is also exercised by Slidev. The November milestone
additionally used a temporary vue-tsc installation with the project's TypeScript
5.9.3 for SFC type checking, without adding a project dependency.

Add permanent tests for concrete bugs or important new behaviour. Reuse source
rewriting and geometry tests rather than asserting source strings in UI files.
Browser validation defaults to navigation and screenshots; automatic clicks,
typing and workflow tests require an explicit request. A unit-test result does
not establish that native clipboard, IME, file picker or fullscreen interactions
have been exercised.

## Distribution

`main` contains the current source. Source versions and published packages are
tracked separately in [current status](status.md) and versioned release notes.
A source merge does not update an installed presentation project.

CI runs all tests, type checking and a clean example-deck static build on Linux
for main pushes and pull requests. `node scripts/check-deck-build.mjs` copies
the human-agent example into a temporary directory and links the frozen
dependencies plus the branch's addon source under the ordinary package alias;
it builds a subpath site, checks local assets and runtime/editor separation,
and cleans up on completion or failure. A targeted Windows job checks parser
resolution and native path assertions; the jobs do not install a released addon.
The Release workflow publishes only on a `v*` tag and verifies the tag against
`package.json`. Updating the version, creating a release tag, publishing npm and
upgrading workbench projects are separate tasks; do not infer them from a request
to push or merge source.


## Runtime integration

The addon installs one Pinia-backed runtime per Vue app, reusing an app's existing
`$pinia` when present. It pins `pinia@3.0.4` and requires Vue `^3.5.11`. New desktop
projects declare Pinia directly; enabling Studio in an existing project preserves
its Pinia and Vue versions. Projects that define stores should explicitly declare
the compatible Pinia dependency themselves.

The public entry is `slidev-addon-studio/runtime` under the deck's package alias.
Components use `useStudioContext()` and `useQuiz()`; setup/services use
`getStudioRuntime(app)` and `dispatchInteraction(runtime, signal)`. The previous
one-argument `dispatchInteraction(signal)` must be migrated. Internal stores and
editor modules are not public application APIs. See [code conventions](custom-code/conventions.md)
for read/reset rules and a service assembly sketch without a network transport.

`presentationDragPlugin(clientRoot: string)` receives Slidev's resolved
`options.clientRoot` from the existing Vite setup. It transforms only that client's
`composables/useDragElements.ts`, disabling native `startDragging` while preserving
position rendering. A missing entry or mismatched method logs an actionable
compatibility warning and leaves the original module intact. This deliberately
keeps a valid deck buildable while making clear that the playback drag lock
is no longer guaranteed. The current lockfile tests/build exercise 52.19.0;
an earlier build exercised the workbench 53.0.0 template. Neither the package's
permissive engine range nor these results establish compatibility with every
Slidev version. Both dev and static builds apply this adapter; native Windows
interaction acceptance is separate.

The package `files` list includes `runtime/`, `setup/`, `components/` and
`docs/custom-code/`, `skills/` and `examples/`. Completed design/plan
records have been removed from the current tree; Git retains their history. Static presentation output uses runtime
and shared logic; editor `client/` UI must not enter the built bundle. Packaging
checks and static builds do not publish a release or validate Windows/multiplayer.


## Desktop package versions and updates

The Tauri host in `desktop/` and the Studio npm package have independent X.Y.Z versions.
`pnpm release:version studio X.Y.Z` synchronizes the addon and example dependency;
`pnpm release:version desktop X.Y.Z` synchronizes the desktop manifest, Tauri config
and Cargo crate/lock. Neither command creates tags or publishes.

`pnpm desktop:dev` packs the current workspace for local development. Formal
`pnpm release:build` and `pnpm --dir desktop build:windows` fetch the exact
already-published Studio version from the root manifest. Release build also
archives NSIS, portable ZIP, addon and SHA256SUMS.txt in a new version directory.
`pnpm release:publish` verifies those files and creates a stable Latest release
using a pre-pushed `desktop-vX.Y.Z` tag; both commands accept `--dry-run`.
Offline dependencies are a separate Runtime Pack, not another desktop build.

`desktop/studio-packages.cjs` owns version/archive selection and registry access.
`desktop/projects.cjs` owns portable project dependency changes and offline baseline
eligibility. `desktop/studio-update.cjs` sequences a user-approved current-project
update; the host supplies dialogs, save, stop and reopen. pnpm retains
ownership of dependency storage. There is no background update service.

The optional bridge `studioUpdate()` capability keeps new Studio usable with old
hosts and standalone browser sessions. Desktop shell version is never used as
an installed Studio version. Package tests use local HTTP and temporary files;
actual Windows dialogs, networking and process restart require manual acceptance.
