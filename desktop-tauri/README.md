# Slidev Studio — Tauri 2 desktop host

This host runs the existing Studio addon and shared-runtime business modules
without Electron. Starting with 0.6.0, Tauri is the primary Windows desktop
client; the old Electron client remains available during its planned retirement.
The shared business modules in `desktop/` are still required. Builds bundle the
exact published npm addon version specified by the root package.json, not the
working-tree addon source.

## Build

Install this directory's pinned Tauri CLI with `pnpm install`. The bundled
helper uses official Node 24.23.0 and pnpm 10.33.0. The preparation script
verifies the Windows Node archive and executable against official
SHASUMS256, and obtains the exact published addon via the existing preparation
script. Downloads are cached under `cache/`.

```sh
pnpm build:windows
```

Uses `/data/sunyunbo/bin/tauri-env win`, outputs the executable, NSIS installer
and online portable ZIP to `out/`. The portable ZIP includes its `studio/`
resource directory: extract the entire directory before starting the exe.
WebView2 must be present for the portable app; the installer can download it.
The 0.6.0 build requires npm addon 0.6.0 to be published first. The asset names
are `Slidev-Studio-Tauri-0.6.0-x64-setup.exe` and
`Slidev-Studio-Tauri-0.6.0-win32-x64-online.zip`, matching the Tauri update checker.
The installer measured about 30 MiB in pre-release testing, down from the
previous Electron online ZIP of 159 MiB. See [release notes](../docs/releases/desktop-0.6.0.md).

## Development and validation

```sh
node scripts/prepare.cjs --dev
node scripts/smoke-helper.cjs
cd src-tauri
PKG_CONFIG=/usr/bin/pkg-config tauri-env linux cargo test
```

On this Linux host the system pkg-config uses the conda GTK/WebKit package
paths supplied by tauri-env and finds the system zlib.pc. For a GUI session
use `PKG_CONFIG=/usr/bin/pkg-config tauri-env vnc pnpm tauri dev --no-dev-server` from this directory (with prepared resources).
Set `SLIDEV_STUDIO_NODE` to an absolute compatible Node binary for Linux dev
if needed. If GTK waits on the existing desktop bus, prepend
`dbus-run-session --` to the command executed by tauri-env.

## Runtime

The helper communicates with Rust on standard input/output using newline
JSON, and writes logs under the app-local data directory. Windows uses a
kill-on-close Job Object for the process tree. Rust only grants the editor
session capability to the exact loopback origin of the running Slidev
process. The injected script preserves `window.studioDesktop` and the
existing `window.__studioProject.save()` handshake.

Standard projects automatically use the shared runtime. On Windows the
installed baseline stays on the project's drive: another drive uses
`<drive>:\.slidev-studio-runtime\<profile-id>\runtimes` and the same
central lock index. Vite 8 cannot correctly turn cross-drive Slidev
glob results into relative module imports. If that drive cannot host a shared
cache, or a project adds custom dependencies, Studio uses a private install.
An optional extracted
Runtime Pack produced by `desktop/scripts/runtime-pack.cjs` can be placed
at `%LOCALAPPDATA%/com.renko.slidev-studio-tauri/runtime-pack` (or
`studio/runtime-pack` next to the application resources) before startup.
The pack should contain `studio-package.json`, the addon tarball and
`offline/win32-x64/`. No pack is included in the online installer.

Native titlebar controls, Alt menu, Ctrl+Shift+M recovery, Ctrl+N/O,
Ctrl+Shift+S and Ctrl+Shift+I remain available; Ctrl+S stays with Studio.

Ctrl+Shift+M also offers **Open editor in system browser** and DevTools to
distinguish the development server from the WebView. The runtime mode,
physical window/work-area bounds, viewport/DPI and initial resource/JS
errors are included in the current project log.


## Updates

The welcome page separates **Version**, **App update** and **Editor update**.
The app checker only offers matching stable Tauri Windows x64 assets, preferring
the NSIS installer, then the portable ZIP, then the release page. It displays
the current/new version, release notes and download size when available, and
opens the selected download in the system browser. Checking never installs
anything or changes a project.

Editor updates are shared with Electron. One confirmation downloads the editor
(typically a few hundred KB), saves the open project, applies the editor,
prepares dependencies and reopens it. Without an open project, the downloaded
editor is used for future new projects. The document and other projects keep
their content; additional dependencies may need a network download.
