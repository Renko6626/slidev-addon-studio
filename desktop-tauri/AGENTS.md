# Tauri desktop host

This directory is independent of the Electron release. Reuse the desktop business
modules; keep native UI and IPC in Rust. Do not change the addon bridge contract.
The standalone pnpm workspace pins the Tauri CLI. Windows builds use tauri-env.
