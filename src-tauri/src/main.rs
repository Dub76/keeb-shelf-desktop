#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod download;
mod folder;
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
use tauri::{Emitter, Manager, State};
use tauri_plugin_window_state::StateFlags;

/// Folder of the collection. One lock for every command that touches it.
struct Data(Mutex<PathBuf>);

/// App folder of this computer: settings, automatic backups and, unless another folder was chosen, the collection.
struct Local(PathBuf);

/// Content of the manifest in a chosen data folder when this app last read or wrote it.
struct Seen(Mutex<Option<Vec<u8>>>);

/// Outcome of the last automatic or manual backup: an error message or None.
struct BackupError(Mutex<Option<String>>);

/// Outcome of the last copy to the second backup location.
struct MirrorError(Mutex<Option<String>>);

/// Held while automatic backups are written or copied. Always locked before `Data`.
struct BackupRun(Mutex<()>);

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
fn with_root_unlocked<T>(data: &State<Data>, local: &State<Local>, f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let root = with_root(data, |r| folder::check(r, &local.0).map(|_| r.to_path_buf()))?;
    no_panic(|| f(&root))
}

fn remember(seen: &State<Seen>, root: &Path) -> Result<(), String> {
    *seen.0.lock().map_err(|_| "Interner Sperrfehler.")? = std::fs::read(store::manifest_path(root)).ok();
    Ok(())
}

#[tauri::command]
fn load(data: State<Data>, local: State<Local>, seen: State<Seen>) -> Result<Value, String> {
    with_root(&data, |r| {
        folder::check(r, &local.0)?;
        remember(&seen, r)?;
        store::load(r)
    })
}

#[tauri::command]
fn save(data: State<Data>, local: State<Local>, seen: State<Seen>, manifest: Value) -> Result<(), String> {
    with_root(&data, |r| {
        folder::check(r, &local.0)?;
        // In a shared folder another computer may have saved meanwhile; never overwrite that.
        if r != local.0 && std::fs::read(store::manifest_path(r)).ok() != *seen.0.lock().map_err(|_| "Interner Sperrfehler.")? {
            return Err("Die Sammlung wurde inzwischen auf einem anderen Computer geändert.".into());
        }
        store::save(r, manifest)?;
        remember(&seen, r)
    })
}

/// The folder in use (no path) or a candidate: does it hold a collection, who else has it open?
#[tauri::command]
fn folder_info(data: State<Data>, local: State<Local>, path: Option<String>) -> Result<Value, String> {
    with_root(&data, |r| {
        let folder = path.map(PathBuf::from).unwrap_or_else(|| r.to_path_buf());
        Ok(serde_json::json!({
            "hasCollection": store::manifest_path(&folder).is_file(),
            "holder": if folder == local.0 { None } else { folder::other_holder(&folder, &local.0) },
        }))
    })
}

#[tauri::command]
fn claim_data_folder(data: State<Data>, local: State<Local>) -> Result<(), String> {
    with_root(&data, |r| { folder::claim(r, &local.0); Ok(()) })
}

/// Switches to another data folder; without a path back to the app folder of this computer.
#[tauri::command(async)]
fn switch_data_folder(app: tauri::AppHandle, run: State<BackupRun>, data: State<Data>, local: State<Local>, path: Option<String>) -> Result<(), String> {
    let _run = run.0.lock().map_err(|_| "Interner Sperrfehler.")?;
    let mut root = data.0.lock().map_err(|_| "Interner Sperrfehler.")?;
    no_panic(|| {
        let target = path.map_or_else(|| local.0.clone(), PathBuf::from);
        folder::switch(&root, &target, &local.0, store::now_ms())?;
        folder::release(&root, &local.0);
        *root = folder::data_folder(&local.0);
        folder::claim(&root, &local.0);
        allow_photos(&app, &root)
    })
}

/// Lets the page show the photos of a chosen folder; the app folder is allowed in tauri.conf.json.
fn allow_photos(app: &tauri::AppHandle, root: &Path) -> Result<(), String> {
    app.asset_protocol_scope().allow_directory(store::photos_dir(root), false).map_err(|e| e.to_string())
}

// Async: runs off the main thread, so converting a large HEIC photo does not freeze the window.
#[tauri::command(async)]
fn add_photo(data: State<Data>, local: State<Local>, path: String, owner_type: String, owner_id: String) -> Result<Value, String> {
    with_root_unlocked(&data, &local, |r| store::add_photo(r, Path::new(&path), &owner_type, &owner_id))
}

/// Downloads one image of an imported entry. The page asks the user first.
#[tauri::command(async)]
fn add_photo_url(data: State<Data>, local: State<Local>, url: String, name: String, owner_type: String, owner_id: String) -> Result<Value, String> {
    with_root_unlocked(&data, &local, |r| store::add_photo_data(r, &download::image(&url, store::MAX_PHOTO_BYTES)?, &name, &owner_type, &owner_id))
}

/// Image bytes pasted from the clipboard, sent as raw body; owner and name come as headers.
#[tauri::command(async)]
fn add_photo_data(data: State<Data>, local: State<Local>, request: tauri::ipc::Request) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Ungültiger Eintrag für das Foto.".into());
    };
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    with_root_unlocked(&data, &local, |r| store::add_photo_data(r, bytes, &header("x-name"), &header("x-owner-type"), &header("x-owner-id")))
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
    // Linux names this folder only when the XDG user folders are set up.
    let downloads = app.path().download_dir().or_else(|_| app.path().home_dir().map(|h| h.join("Downloads"))).map_err(|e| e.to_string())?;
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
fn backup_status(data: State<Data>, local: State<Local>, error: State<BackupError>, mirror: State<MirrorError>) -> Result<Value, String> {
    let mirror_error = mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())?.clone();
    let backup_error = error.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())?.clone();
    with_root(&data, |root| {
        let r = &local.0;
        Ok(serde_json::json!({
            "dataFolder": root,
            "local": root == r,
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
#[tauri::command(async)]
fn set_backup_mirror(run: State<BackupRun>, data: State<Data>, local: State<Local>, error: State<BackupError>, mirror: State<MirrorError>, path: Option<String>) -> Result<Value, String> {
    let _run = run.0.lock().map_err(|_| "Interner Sperrfehler.")?;
    let result = no_panic(|| {
        let r = &local.0;
        store::set_backup_mirror(r, path.as_deref().map(Path::new))?;
        store::sync_backup_mirror(r)
    });
    *mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = result.err();
    backup_status(data, local, error, mirror)
}

/// Backs up right away, at any age of the newest backup. Returns false if nothing changed since then.
#[tauri::command(async)]
fn backup_now(run: State<BackupRun>, data: State<Data>, local: State<Local>, error: State<BackupError>, mirror: State<MirrorError>) -> Result<bool, String> {
    let _run = run.0.lock().map_err(|_| "Interner Sperrfehler.")?;
    let result = with_root(&data, |r| { folder::check(r, &local.0)?; store::auto_backup(r, &local.0, store::now_ms(), true) });
    *error.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = result.clone().err();
    let mirrored = no_panic(|| store::sync_backup_mirror(&local.0));
    *mirror.0.lock().map_err(|_| "Interner Sperrfehler.".to_string())? = mirrored.err();
    result
}

#[tauri::command]
fn set_automatic_backups(data: State<Data>, local: State<Local>, enabled: bool) -> Result<(), String> {
    with_root(&data, |_| store::set_automatic_backups(&local.0, enabled))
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
fn export_zip(data: State<Data>, local: State<Local>, dest: String) -> Result<bool, String> {
    with_root(&data, |r| { folder::check(r, &local.0)?; store::export_zip(r, Path::new(&dest)) })
}

/// Checks a backup before a restore. Async: reading all photos of a large backup takes a while.
#[tauri::command(async)]
fn inspect_backup(src: String) -> Result<Value, String> {
    no_panic(|| store::inspect_zip(Path::new(&src)))
}

#[tauri::command]
/// Returns where the previous collection was kept, if there was one.
fn import_zip(data: State<Data>, seen: State<Seen>, src: String) -> Result<Option<String>, String> {
    with_root(&data, |r| {
        if !r.is_dir() {
            return Err("Der Datenordner ist nicht erreichbar oder noch nicht synchronisiert.".into());
        }
        let (_, previous) = store::import_zip(r, Path::new(&src))?;
        remember(&seen, r)?;
        Ok(previous.map(|p| p.to_string_lossy().into_owned()))
    })
}

/// The daily backup and its copy, beside the page: reading all photos takes long for large collections and cloud folders.
fn start_backup(app: &tauri::AppHandle) {
    let (run, data, local) = (app.state::<BackupRun>(), app.state::<Data>(), app.state::<Local>());
    let Ok(_run) = run.0.lock() else { return };
    let root = || with_root(&data, |r| Ok(r.to_path_buf()));
    let result = no_panic(|| if store::automatic_backups(&local.0) { store::background_backup(root, &local.0, store::now_ms()) } else { Ok(false) });
    if let Ok(mut error) = app.state::<BackupError>().0.lock() {
        *error = result.err(); // shown in the sidebar
    }
    let mirrored = no_panic(|| store::sync_backup_mirror(&local.0));
    if let Ok(mut error) = app.state::<MirrorError>().0.lock() {
        *error = mirrored.err();
    }
    let _ = app.emit("backup-finished", ());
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
            // An AppImage runs inside its read-only image. "Print to File" proposes the current folder
            // if there is no documents folder, and the PDF was lost without a message.
            #[cfg(target_os = "linux")]
            if std::env::var_os("APPIMAGE").is_some() {
                let _ = std::env::set_current_dir(app.path().home_dir()?);
            }
            let local = app.path().app_data_dir()?;
            std::fs::create_dir_all(&local)?;
            let root = folder::data_folder(&local);
            if root != local {
                let _ = allow_photos(app.handle(), &root);
            }
            store::remove_partial_backups(&local);
            // Before the page can add photos; failures only leave extra files.
            // Never in a shared folder: photos of the other computer can arrive before its manifest does.
            if root == local {
                let _ = no_panic(|| store::prune_orphan_photos(&root));
            }
            app.manage(Installer(Mutex::new(None)));
            app.manage(BackupError(Mutex::new(None)));
            app.manage(MirrorError(Mutex::new(None)));
            app.manage(Data(Mutex::new(root)));
            app.manage(Seen(Mutex::new(None)));
            app.manage(Local(local));
            app.manage(BackupRun(Mutex::new(())));
            let handle = app.handle().clone();
            std::thread::spawn(move || start_backup(&handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![load, save, add_photo, add_photo_url, add_photo_data, clipboard_files, clipboard_image, remove_photo_file, photos_dir, backup_status, set_backup_mirror, backup_now, set_automatic_backups, copy_text, read_text_file, write_text_file, write_xlsx, print_report, export_zip, inspect_backup, import_zip, download_update, install_update, folder_info, claim_data_folder, switch_data_folder])
        .build(tauri::generate_context!())
        .expect("error while running Keeb Shelf")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Ok(root) = app.state::<Data>().0.lock() {
                    folder::release(&root, &app.state::<Local>().0);
                }
            }
        });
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
