# Supported boundaries and limitations

[Back to documentation](README.md)

- Editing only works while `slidev` is running with the editor enabled. A built,
  exported or printed deck contains none of Studio's editing UI.
- Slides imported from another file with `src:` can be reordered only within
  their own file.
- The first slide of the entry file cannot be deleted or moved: its frontmatter
  is the deck's global configuration.
- Components Slidev generates rather than authors write, such as `Monaco`,
  `Mermaid` and `PlantUml`, are left out of the palette: they take a compressed
  payload, so a hand-written tag cannot render. Write the fenced code block
  instead and Slidev emits them for you.
- A component whose template has several root nodes is left out too. Vue drops
  fallthrough attributes on a fragment root, so such a component can never carry
  the annotation that makes it selectable.
- Prop extraction understands `defineProps` and the Options API. Anything more
  exotic simply shows no props; the component still works, and a `<studio>`
  block can describe the props by hand.
- A nested element may share its source range with siblings. Studio does not
  offer independent geometry for a shared block. The inspector points to the
  owning Markdown; if an object cannot be located it explicitly labels the
  page start rather than guessing an object line.
- Classes on a Markdown block use MDC's trailing `{.class}`, which attaches to
  the last element on the line. That is the block itself for a one-line
  paragraph or heading, so those are offered. A list, a quote and a paragraph
  written across several lines are not: the class would land on the last
  `<li>`, or inside the quote, or on a `<span>` around the last few words.
  Wrap the block in a `<div>` to style it as a whole.
- Two blocks that are byte for byte identical cannot be told apart if the line
  hint is ever wrong. Studio says so and refuses rather than picking one.
- Slidev's normal navigation controls are hidden while Studio is open and
  restored when it closes. Clipboard and object-editing shortcuts yield to text
  inputs and to the presentation when Studio is closed.
- Page recovery lists hidden slides by their source file, including loaded Markdown
  imports. Unhide clears the effective `hide` and `disabled` flags. It does not
  add a page to an excluded `src` range or load unrelated Markdown files.
- Restore last deletion is separate from object undo. It keeps one deletion
  per running dev server and restores the original file bytes only if the file
  still matches its post-deletion snapshot. Browser refresh keeps the record;
  restarting the project or deleting another page replaces it.
- Adding a slide uses Slidev's hot update. Studio opens the new slide once its
  route and editable source are ready. If the update stalls, refresh to open the saved slide.
  Duplicating, deleting and reordering slides reload the editor. All four operations clear undo history.
- Content a component renders from *other* slides, such as `<Toc>`, carries
  those slides' own annotations. Clicking an entry there selects nothing:
  its lines belong to a different slide, and following them would edit it.
- A usage example that abbreviates, such as `:items="[{ … }, …]"`, is still
  inserted as the snippet but cannot be previewed, since it is not valid
  JavaScript. Add `preview:` to the `<studio>` block to give the palette
  something it can render.
- If your project sets `slidev.markdown.markdownSetup` in its own Vite config,
  it replaces the addon's and click-to-select stops working. Studio warns on
  startup. Call `studioMarkdownSetup(md)` from your setup to restore it:

  ```ts
  import { studioMarkdownSetup } from 'slidev-addon-studio/node/markdown-source'

  export default {
    slidev: {
      markdown: {
        markdownSetup(md) {
          studioMarkdownSetup(md)
          // your own plugins here
        },
      },
    },
  }
  ```


## Current editor boundaries

- Source is read-only. Page text comes from Slidev's original Markdown,
  including frontmatter and notes. A selected catalog component shows its file
  path. Vue components also offer their full source on demand.
  A saved page reference identifies the current source snapshot and selection,
  not persistent object IDs. The preview address belongs to the running dev
  server and may not be accessible from an agent on another machine.
  Guide and skill paths describe existing files on the Slidev server; Studio
  can explicitly generate or update root `AGENTS.md` and `CLAUDE.md` from its
  built-in template without overwriting user-customized files or creating
  symlinks. A stale selection after saving prevents reference copying until
  the user reselects.
  The project script inventory is not a dependency graph. Clipboard can require a
  secure browser context; the read-only text can also be selected manually.
- The desktop native project menu and Ctrl/Cmd+Shift+M do not depend on project
  compilation. Explicit reload/home commands require confirmation and bypass the
  renderer save hook, preserving disk files and potentially discarding unapplied
  edits. The last attempted project remains available for diagnostics after failed
  startup. This does not isolate the full Studio app, arbitrary script hangs or
  every renderer failure. Browser-only users repair shared startup errors externally.
- Component palette previews catch descendant runtime failures and fall back to
  the component name; thumbnail handling remains independent. Compilation failures
  still use Vite/Slidev diagnostics. Recent client errors are available only if the
  client loaded; native diagnostics use the existing process log.

- Standalone File manages the current project only. The optional Windows desktop
  host supplies creating, opening, saving a copy and closing projects. No generic
  file editor or file rename/delete operations are added. Windows native behavior
  remains subject to preview testing; the current source and Windows preview have separate delivery records; new
  media behavior still requires acceptance on Windows. See [desktop validation](../desktop/README.md).
- Updated desktop hosts provide explicit Studio package updates. Opening an existing
  project preserves its version; the Tauri shell is updated separately. An optional
  independent Runtime Pack can seed standard dependencies; new dependencies may
  need a network download. Windows update behavior still needs acceptance.
- Project ZIP is a source transfer format, not an offline runtime. Dependencies
  and external assets are not embedded, and local `link:` dependencies are not
  rewritten. Source symlinks and imported Markdown outside the project must be
  moved inside before export. Archives are generated in memory; avoid editing
  the same project externally while a download is being prepared.
- The project tree omits the same local files as export: dependencies, Git
  metadata, build output, caches, `.env` values and `.npmrc`/Yarn local config.
  File's presentation export entry opens Slidev's existing browser exporter after
  saving. PDF uses printing; PNGs are a tar.gz archive and PPTX slides are images.
  Desktop export opens the system browser, so keep the project running. Image
  capture requires sharing the current tab. Editable PPTX
  conversion and PowerPoint import are not supplied. Disabling `browserExporter`
  disables this entry.
- Hosts with `exportWebPlayback()` can build a static-site ZIP with miniserve for
  Windows x64. This capability needs both the updated desktop host and addon;
  browser sessions and older hosts omit the entry. The package excludes speaker
  notes and supplies no source editor. Keep the source project and re-export after
  editing. Builds use the project's CLI and font/asset configuration; external
  resources and services may still need a network connection. Media decoding and
  autoplay remain browser-dependent. The launcher serves the site root on
  `127.0.0.1:8080`; resolve port conflicts manually as described in its README.
  Avoid changing the project while exporting. Archives are built in memory;
  large media increases memory usage. Export does not install missing build tools.
- Hosts with the optional `importProject()` capability can extract project ZIPs
  into an empty directory and follow the normal opening workflow. The user picks
  a nested Markdown entry when there is no root `slides.md`; no new entry manifest
  is added. Old hosts and browser sessions can unzip externally. Native Windows
  import dialogs and browser export require manual acceptance.
- Save reports failed writes and stops export; it does not add automatic retry
  or recovery. Check the files and refresh after a failed write. Only applied
  text is automatically written; Ctrl/Cmd+S also applies the active text and notes.

- New text boxes and pictures have dedicated controls. Supported native prose
  also shares the text controls; no automatic document migration is performed.
- Tables are `StudioTable` components with plain-text cells and bound
  `columns`/`rows` props. Cells and headers are edited in place on the canvas;
  Tab and Shift+Tab move between cells, and Tab after the last cell appends a
  row. The sidebar holds the current column's properties rather than a data
  grid, so large tables rely on canvas zoom and the contextual Table tab.
  Shift-click and Shift-drag select rectangles, and the Table tab can select
  whole rows or columns. Clearing the selection clears each affected merged
  cell once. Alignment applies to the full columns the selection covers.
  Clipboard ranges use plain text, and pasting stops if any destination cell
  overlaps a merge. Merges are stored in a separate `merges` prop and keep the
  top-left content, clearing the other cells. Rows and columns inserted inside
  a merge extend it, deletion shrinks it, and moving a row or column that
  intersects a merge is refused. Row
  heights and column widths are written as props; the row height acts as a
  minimum, so long content still grows the row. The last body row's bottom edge
  is not a drag handle (use the sidebar). Column boundaries are measured on a
  row no merge splits; when every row is merged the range highlight still
  works, but column widths are edited in the sidebar instead of by dragging.
  A header merge stays in the source when the header is hidden and returns when
  it is shown. The optional rich mode stores an inline HTML subset
  (`strong/em/u/s/code/a/span/br` and equivalent bold/italic/strike tags) in
  the same props. The supported inline styles are colour, background colour,
  font size, weight, normal/italic style and underline/strikethrough;
  per-cell font family is not supported. The Home tab formats the active rich
  cell and pastes as plain text with soft breaks. Cell backgrounds, cell borders, vertical
  alignment and cell-level alignment are not panel controls: give the table a
  `class` and let agent CSS handle them, since Studio preserves unknown
  attributes. Cell HTML outside the subset stops visual editing and falls back
  to source. Markdown table conversion still flattens inline formatting, and a
  `StudioTable` cannot be converted back to Markdown. A positioned table sizes
  itself from its rows unless a height is set.
- Studio text boxes support character-level fonts, sizes, colours and marks,
  paragraph alignment/spacing and lists. Automatic height and fixed size are
  available; fixed boxes support vertical alignment and all eight resize handles.
  Box padding is source-backed. Overflow is reported for the selected fixed box,
  remains visible and is not auto-shrunk. Native prose and component fields keep
  their existing layout. Layout edits wrap text in one ordinary content div;
  opening an old box alone does not migrate its markup.
  Images in Fill frame mode support horizontal/vertical
  `object-position` percentages and a 50%/50% centre reset. The frame and source
  image remain unchanged; draggable crop tools and editable SVG paths are not included.
- Font choices distinguish imported project fonts from installed or local
  candidate families. The picker queries installed family names using the browser's
  Local Font Access API when available and permitted; otherwise it offers common
  candidate families and accepts a manually typed name. Choosing a local name
  does not copy its font file. Glyph coverage is not inferred from a font name. Import
  WOFF2/WOFF/TTF/OTF files (32 MiB each), explicitly provide family/weight/style,
  and use files you may distribute. Registration is standard `@font-face` CSS in
  `public/fonts/studio-fonts.css`; static builds and project ZIPs include it and
  the original font files. Existing remote fonts remain remote. Font conversion,
  glyph subsetting, automatic extraction of installed font files or their face
  metadata, and font deletion are not provided. The selected family does not automatically
  alter a text selection's bold or italic marks.
- Rich text supports Studio text boxes, ordinary ATX Markdown headings and
  paragraphs, standalone HTML headings/paragraphs, ordinary supported Markdown
  lists and generated HTML lists.
  Heading levels, document flow and existing root attributes are retained; font,
  size and colour changes use standard HTML when Markdown cannot express them.
  Editing is scoped to one block; new paragraphs become siblings. Setext headings,
  other Markdown structures and complex HTML use source editing. Frontmatter
  text and question labels use plain-text editing; mixed containers are not
  edited visually across existing blocks. Unsupported custom source markup opens as source rather than
  being silently normalised by the text schema. The accepted markup is limited to
  paragraphs/divs, ordered/unordered lists and their items, and supported inline
  marks; arbitrary classes, attributes, custom components and styles inside an
  editable body are not preserved by visual editing. Root attributes remain
  outside the text schema.
  Editing-session history and the existing whole-deck history are separate: after
  applying, the text session is one deck action; reopening starts a new text history.
- On hand-authored boxes, underline/strikethrough inherited from the root or a
  theme cannot currently be removed by the local mark buttons. Ordinary new
  text boxes use local marks and are not affected; edit the root style in source.
- Object clipboard data is limited to the same origin and Vite base. Top-level
  blocks are supported; list items, nested sublists, nested HTML sub-elements and
  frontmatter-only text are not independent clipboard objects. The clipboard
  preserves each copied object's positioning and click-animation wrappers, including
  multiple independent positioned objects. It does not copy arbitrary parent
  layout or shared-group semantics.
- Clipboard managers or other applications may remove Studio's custom clipboard
  format. Copy the object again in Studio if canvas paste no longer recognises it.
- Screenshots and external images can be pasted when the clipboard supplies an
  image file. The first image is saved as a local asset and inserted as a picture;
  image URLs supplied only as text are not downloaded. Text editing retains native
  paste behavior.
- Create copy remains available for individual list items under the existing
  list-editing rules; this is separate from cross-slide clipboard copying.
- Source-order changes and returning positioned objects to document flow require
  editing Markdown. Visual layer order remains supported.
- Multiple selection supports independently positioned Studio text boxes, pictures,
  shapes and components with definite source ranges on the current slide. Shift-click
  toggles membership; dragging from empty slide space box-selects, with Shift adding
  to the selection. Batch move/copy/delete, alignment and equal-gap distribution are
  one undo step per action. Distribution needs at least three objects. Font and
  Paragraph controls are disabled during multiple selection; permanent grouping,
  batch resizing/rotation and selection across slides are not provided.
- Layers opens from View, Object or the right-hand inspector. Only supported text
  boxes, pictures and shapes within the same parent container can change order.
  Unknown components are selectable only; containers keep their own stacking
  contexts. CSS order is saved in source and retained in static builds. Backgrounds
  are excluded from object selection, box-selection, clipboard and layer lists.
- Free-canvas background colour, picture and removal controls apply to blank pages
  and pages made of independent positioned objects. Document-flow content disables
  these controls; existing layout background parameters remain separate. An effective
  change clears the object selection. Pictures fill the page from the centre; the
  background is saved as a non-interactive source element below page objects.
- Canvas view supports 25–300% zoom and panning; Fit to window restores automatic
  fitting. Finish text editing before changing the view. These controls do not
  change source geometry or presentation size. The Windows desktop host is
  distributed as a ZIP; desktop and addon releases are versioned separately.


## Custom runtime boundaries

- The public runtime requires Vue `^3.5.11` and uses Pinia `3.0.4`. An existing
  project's Vue/Pinia dependencies are preserved when Studio is enabled; check
  compatibility explicitly when upgrading that project.
- Quiz answers and the first-correct question count are browser-memory trial
  state. Navigation and fullscreen preserve it; editing transitions, explicit
  `resetTrial()` and refresh reset it. Configuration changes reset that question.
  `clear-pending` clears one question's choices/result without removing its credit.
- Palette previews and thumbnails receive independent runtimes; their active flag
  is false. Custom author code must use the provided context. This is not a
  sandbox for arbitrary scripts or module-level side effects.
- `dispatchInteraction` requires an explicit runtime as its first argument.
  Rejected signals return false without queuing. Global layers can read the count,
  but their `useQuiz` question lookup and dispatch are inactive.
- `canRunServices` expresses runtime eligibility, not authorization to connect.
  Integrations still need explicit configuration and lifecycle cleanup. No remote
  transport, phone UI, identities, host reveal flow, persistence or cross-device
  synchronization is supplied.
- Presentation layout dragging is disabled by a narrow adapter for Slidev's private
  `useDragElements.ts`. The current source is checked against the lockfile's
  Slidev 52.19.0; earlier builds also exercised the workbench 53.0.0 template.
  If the entry is absent or its method no longer matches, Studio emits a
  compatibility warning in the development/build log and leaves upstream
  behavior intact rather than aborting an otherwise valid presentation.
  Double-click may then activate native dragging; use a verified Slidev
  version or update the adapter before relying on the playback drag lock.
  Private APIs can change despite the permissive package version range.
  Windows native behavior and real remote/multiplayer workflows still need
  separate acceptance.
- Runtime, examples and desktop template changes here are source changes; publishing,
  Windows repackaging and sibling workbench upgrades remain separate tasks.

## Native media

New StudioMedia objects use native browser decoding; the editor does not transcode, trim or mix media. Autoplay may be blocked and offers a manual start. Leaving the playing slide pauses and resets, so this is not cross-slide background music. Existing SlidevVideo/raw media tags keep their previous behavior. See [media formats](custom-code/media.md).
