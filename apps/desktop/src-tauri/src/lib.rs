mod fs_bridge;
mod startup;
mod tray;

use fs_bridge::{ScopedFileHandle, ScopedFileRegistry};
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
fn register_send_paths(
    paths: Vec<String>,
    registry: State<'_, ScopedFileRegistry>,
) -> Result<Vec<ScopedFileHandle>, String> {
    paths
        .into_iter()
        .map(|p| registry.register_read_path(PathBuf::from(p)))
        .collect()
}

#[tauri::command]
fn read_file_chunk(
    handle_id: String,
    offset: u64,
    length: usize,
    registry: State<'_, ScopedFileRegistry>,
) -> Result<Vec<u8>, String> {
    registry.read_chunk(&handle_id, offset, length)
}

#[tauri::command]
fn prepare_save_target(
    directory: String,
    filename: String,
    registry: State<'_, ScopedFileRegistry>,
) -> Result<String, String> {
    registry.register_write_target(&PathBuf::from(directory), &filename)
}

#[tauri::command]
fn write_file_chunk(
    handle_id: String,
    offset: u64,
    bytes: Vec<u8>,
    registry: State<'_, ScopedFileRegistry>,
) -> Result<(), String> {
    registry.write_chunk(&handle_id, offset, &bytes)
}

#[tauri::command]
fn finalize_saved_file(
    handle_id: String,
    commit: bool,
    registry: State<'_, ScopedFileRegistry>,
) -> Result<Option<String>, String> {
    registry.finalize_write(&handle_id, commit)
}

#[tauri::command]
fn get_launch_on_startup() -> Result<bool, String> {
    startup::is_launch_on_startup_enabled()
}

#[tauri::command]
fn set_launch_on_startup(enabled: bool) -> Result<bool, String> {
    startup::set_launch_on_startup(enabled)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(ScopedFileRegistry::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            tray::setup_tray(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            register_send_paths,
            read_file_chunk,
            prepare_save_target,
            write_file_chunk,
            finalize_saved_file,
            get_launch_on_startup,
            set_launch_on_startup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DropLink desktop application");
}
