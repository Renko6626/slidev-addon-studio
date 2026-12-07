fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "studio_project",
            "studio_updates",
            "studio_web_playback",
            "studio_status",
            "studio_save_result",
            "studio_window",
            "studio_diagnostic",
        ]),
    ))
    .expect("Tauri build failed");
}
