#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod download;
mod gps;
mod heic;
#[cfg(target_os = "linux")]
mod linux_clipboard;
mod scale;
mod store;
mod update;

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, State};
use tauri_plugin_window_state::StateFlags;

/// One lock for every command that touches the data directory.
struct Data(Mutex<PathBuf>);

/// Outcome of the last automatic or manual backup: an error message or None.
struct BackupError(Mutex<Option<String>>);

/// Outcome of the last copy to the second backup location.
struct MirrorError(Mutex<Option<String>>);

/// Installer that was loaded and checked in this run.
struct Installer(Mutex<Option<PathBuf>>);

/// Turns a panic into an error message. A command that panics on the main thread would close the app.
fn no_panic<T>(f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).unwrap_or_else(|_| Err("Interner Fehler. Die Aktion wurde abgebrochen.".into()))
}

fn with_root<T>(data: &State<Data>, f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let root = data.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())?;
    no_panic(|| f(&root))
}

/// For slow photo conversion: does not hold the lock, so the other commands on the main thread never wait
/// for it. Safe because a new photo is written under a new name and the page blocks imports meanwhile.
fn with_root_unlocked<T>(data: &State<Data>, f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let root = with_root(data, |r| Ok(r.to_path_buf()))?;
    no_panic(|| f(&root))
}

#[tauri::command]
fn load(data: State<Data>) -> Result<Value, String> {
    with_root(&data, store::load)
}

#[tauri::command]
fn save(data: State<Data>, manifest: Value) -> Result<(), String> {
    with_root(&data, |r| store::save(r, manifest))
}

// Async: runs off the main thread, so converting a large HEIC photo does not freeze the window.
#[tauri::command(async)]
fn add_photo(data: State<Data>, path: String, owner_type: String, owner_id: String) -> Result<Value, String> {
    with_root_unlocked(&data, |r| store::add_photo(r, Path::new(&path), &owner_type, &owner_id))
}

/// Downloads one image of an imported entry. The page asks the user first.
#[tauri::command(async)]
fn add_photo_url(data: State<Data>, url: String, name: String, owner_type: String, owner_id: String) -> Result<Value, String> {
    with_root_unlocked(&data, |r| store::add_photo_data(r, &download::image(&url, store::MAX_PHOTO_BYTES)?, &name, &owner_type, &owner_id))
}

/// Image bytes pasted from the clipboard, sent as raw body; owner and name come as headers.
#[tauri::command(async)]
fn add_photo_data(data: State<Data>, request: tauri::ipc::Request) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Ungültiger Eintrag für das Foto.".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    with_root_unlocked(&data, |r| store::add_photo_data(r, bytes, &header("x-name"), &header("x-owner-type"), &header("x-owner-id")))
}

/// Paths of files copied in the Windows Explorer (CF_HDROP) or a Linux file manager: the webview
/// passes no image for them on paste. macOS: empty; WebKit hands copied images to the paste event.
/// Async, so it does not run on the main thread, which the Linux clipboard needs.
#[tauri::command]
async fn clipboard_files(app: tauri::AppHandle) -> Vec<String> {
    let _ = &app;
    #[cfg(windows)]
    return clipboard_win::get_clipboard(clipboard_win::formats::FileList).unwrap_or_default();
    #[cfg(target_os = "linux")]
    return linux_clipboard::files(&app);
    #[cfg(not(any(windows, target_os = "linux")))]
    Vec::new()
}

/// Copies text for the context menu. The page itself may only write to the clipboard right after a
/// click inside it, which a click in the native menu is not.
#[tauri::command]
async fn copy_text(app: tauri::AppHandle, text: String) -> Result<(), String> {
    let _ = (&app, &text);
    #[cfg(windows)]
    return clipboard_win::set_clipboard(clipboard_win::formats::Unicode, &text).map_err(|e| e.to_string());
    #[cfg(target_os = "linux")]
    return linux_clipboard::set_text(&app, text).ok_or_else(|| "Die Zwischenablage ist nicht erreichbar.".to_string());
    #[cfg(not(any(windows, target_os = "linux")))]
    Err("Die Zwischenablage ist nicht erreichbar.".into())
}

/// A copied image as PNG bytes (empty if none). Only Linux needs it: WebKitGTK's paste event
/// carries no image data, while WebView2 and WebKit on macOS hand the image to the page.
#[tauri::command]
async fn clipboard_image(app: tauri::AppHandle) -> tauri::ipc::Response {
    let _ = &app;
    #[cfg(target_os = "linux")]
    return tauri::ipc::Response::new(linux_clipboard::image_png(&app).unwrap_or_default());
    #[cfg(not(target_os = "linux"))]
    tauri::ipc::Response::new(Vec::new())
}

/// Loads and checks the installer of a new version. "none": no installer fits this build.
/// "install": install_update can start it. "folder": the user installs it (Linux).
#[tauri::command(async)]
fn download_update(app: tauri::AppHandle, installer: State<Installer>, version: String) -> Result<Value, String> {
    let downloads = app.path().download_dir().map_err(|e| e.to_string())?;
    let Some(path) = no_panic(|| update::download(&version, &downloads))? else {
        return Ok(serde_json::json!({ "action": "none" }));
    };
    let answer = serde_json::json!({ "action": if cfg!(windows) { "install" } else { "folder" }, "path": path });
    *installer.0.lock().map_err(|_| "Interner Sperrfehler.")? = Some(path);
    Ok(answer)
}

/// Starts the checked installer. The page closes the app afterwards.
#[tauri::command]
fn install_update(installer: State<Installer>) -> Result<(), String> {
    let path = installer.0.lock().map_err(|_| "Interner Sperrfehler.")?.clone().ok_or("Das Update ist noch nicht geladen.")?;
    if path.extension().is_some_and(|e| e == "exe") {
        // Replaces the app in place and restarts it. The wizard would run the old uninstaller, which offers to delete the collection.
        return std::process::Command::new(path).args(["/P", "/R", "/UPDATE"]).spawn().map(|_| ()).map_err(|e| e.to_string());
    }
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_photo_file(data: State<Data>, record: Value) -> Result<(), String> {
    with_root(&data, |r| store::remove_photo_file(r, &record))
}

#[tauri::command]
fn photos_dir(data: State<Data>) -> Result<String, String> {
    with_root(&data, |r| Ok(store::photos_dir(r).to_string_lossy().into_owned()))
}

#[tauri::command]
fn backup_status(data: State<Data>, error: State<BackupError>, mirror: State<MirrorError>) -> Result<Value, String> {
    let mirror_error = mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())?.clone();
    let backup_error = error.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())?.clone();
    with_root(&data, |r| {
        Ok(serde_json::json!({
            "entries": store::auto_backups(r).iter().map(|(ms, path)| serde_json::json!({ "createdAt": ms, "path": path })).collect::<Vec<_>>(),
            "automatic": store::automatic_backups(r),
            "dir": store::auto_backups_dir(r),
            "error": backup_error,
            "mirror": store::backup_mirror(r),
            "mirrorError": mirror_error,
        }))
    })
}

/// Sets or clears the second backup location and copies the automatic backups there right away.
#[tauri::command]
fn set_backup_mirror(data: State<Data>, error: State<BackupError>, mirror: State<MirrorError>, path: Option<String>) -> Result<Value, String> {
    let result = with_root(&data, |r| {
        store::set_backup_mirror(r, path.as_deref().map(Path::new))?;
        store::sync_backup_mirror(r)
    });
    *mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = result.err();
    backup_status(data, error, mirror)
}

/// Backs up right away, at any age of the newest backup. Returns false if nothing changed since then.
#[tauri::command(async)]
fn backup_now(data: State<Data>, error: State<BackupError>, mirror: State<MirrorError>) -> Result<bool, String> {
    let result = with_root(&data, |r| store::auto_backup(r, store::now_ms(), true));
    *error.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = result.clone().err();
    let mirrored = with_root(&data, store::sync_backup_mirror);
    *mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = mirrored.err();
    result
}

#[tauri::command]
fn set_automatic_backups(data: State<Data>, enabled: bool) -> Result<(), String> {
    with_root(&data, |r| store::set_automatic_backups(r, enabled))
}

/// CSV files chosen in a file dialog. 10 MiB is far above any real collection.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size > 10 * 1024 * 1024 {
        return Err("Die Datei ist größer als 10 MiB.".into());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "Die Datei ist kein UTF-8-Text. In Excel bitte als „CSV UTF-8“ speichern.".into())
}

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> {
    store::write_atomic(Path::new(&path), content.as_bytes())
}

#[tauri::command]
fn write_xlsx(path: String, entries: Vec<(String, String)>) -> Result<(), String> {
    no_panic(|| store::write_text_zip(Path::new(&path), &entries))
}

/// Opens the system print dialog; the page's print stylesheet shows only the report.
#[tauri::command]
fn print_report(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

/// Returns whether the macOS app can read the backup.
#[tauri::command]
fn export_zip(data: State<Data>, dest: String) -> Result<bool, String> {
    with_root(&data, |r| store::export_zip(r, Path::new(&dest)))
}

#[tauri::command]
fn import_zip(data: State<Data>, src: String) -> Result<Value, String> {
    with_root(&data, |r| store::import_zip(r, Path::new(&src)))
}

fn main() {
    tauri::Builder::default()
        // First plugin, as its docs ask: a second start only brings the running window to the front,
        // so two instances never write the same data (like the macOS app).
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Size and position of the window are kept, as macOS does for the Mac app.
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED).build())
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            std::fs::create_dir_all(&root)?;
            // A failed backup must not keep the app from starting; the sidebar shows the error.
            let error = no_panic(|| if store::automatic_backups(&root) { store::auto_backup(&root, store::now_ms(), false) } else { Ok(false) }).err();
            // After the backup, so a backup still has every file; failures only leave extra files.
            let _ = no_panic(|| store::prune_orphan_photos(&root));
            let mirror_error = no_panic(|| store::sync_backup_mirror(&root)).err();
            app.manage(Installer(Mutex::new(None)));
            app.manage(BackupError(Mutex::new(error)));
            app.manage(MirrorError(Mutex::new(mirror_error)));
            app.manage(Data(Mutex::new(root)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![load, save, add_photo, add_photo_url, add_photo_data, clipboard_files, clipboard_image, remove_photo_file, photos_dir, backup_status, set_backup_mirror, backup_now, set_automatic_backups, copy_text, read_text_file, write_text_file, write_xlsx, print_report, export_zip, import_zip, download_update, install_update])
        .run(tauri::generate_context!())
        .expect("error while running Keeb Shelf");
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_panic_becomes_an_error() {
        assert_eq!(super::no_panic(|| Ok(1)), Ok(1));
        let empty: Vec<u8> = Vec::new();
        assert!(super::no_panic(|| Ok(empty[0])).unwrap_err().starts_with("Interner Fehler."));
    }
}
