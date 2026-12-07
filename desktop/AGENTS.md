# Tauri desktop host

This is the sole desktop host. Keep native UI, IPC and process ownership in Rust,
and project/runtime/update/export logic in the adjacent Node modules. Do not
change the addon bridge contract. The standalone pnpm workspace pins Tauri CLI,
pnpm and JSZip; Windows builds use tauri-env. Published builds consume the
exact npm addon version, never a repack of working-tree source.
