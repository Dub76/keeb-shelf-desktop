//! Storage in the schema-6 backup format shared with the macOS app.
//!
//! Layout below the app data directory:
//!   Current/manifest.json, Current/photos/<id>.<ext>
//!   Backups/before-import-<millis>/   (previous Current, kept on import)

use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

// Same limits as the macOS app, except for the total size: versions up to 0.8.0 kept photos in full size
// and wrote larger backups, which must stay readable here.
const MAX_ARCHIVE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 10 * 1024 * 1024;
pub const MAX_PHOTO_BYTES: u64 = 30 * 1024 * 1024;
const MAX_PHOTO_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAC_MAX_BYTES: u64 = 500 * 1024 * 1024;
const MAX_PHOTOS: usize = 50_000;
const MAX_ITEMS_PER_KIND: usize = 10_000;
pub const KINDS: [&str; 5] = ["boards", "keycapSets", "artisanSets", "switchSets", "pcbs"];

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn current_dir(root: &Path) -> PathBuf {
    root.join("Current")
}

pub fn manifest_path(root: &Path) -> PathBuf {
    current_dir(root).join("manifest.json")
}

pub fn photos_dir(root: &Path) -> PathBuf {
    current_dir(root).join("photos")
}

pub fn empty_manifest() -> Value {
    let now = now_ms();
    json!({
        "schemaVersion": 6,
        "format": "keyboard-manager-zip",
        "meta": { "version": env!("CARGO_PKG_VERSION"), "createdAt": now, "updatedAt": now, "language": "de",
                  "note": "ZIP-Backup mit Manifest und Bilddateien." },
        "lists": {},
        "gallery": { "showFields": { "manufacturer": true, "format": true, "switches": true, "keycaps": false } },
        "boards": [], "keycapSets": [], "artisanSets": [], "switchSets": [], "photos": []
    })
}

fn is_valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Detects the image type from its bytes. Returns (mime, extension).
pub fn sniff_image(data: &[u8]) -> Option<(&'static str, &'static str)> {
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("image/jpeg", "jpg"))
    } else if data.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("image/png", "png"))
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some(("image/gif", "gif"))
    } else if data.len() >= 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP" {
        Some(("image/webp", "webp"))
    } else if data.len() >= 12 && &data[4..8] == b"ftyp" && matches!(&data[8..12], b"heic" | b"heix" | b"mif1" | b"msf1") {
        Some(("image/heic", "heic"))
    } else {
        None
    }
}

fn ext_for_mime(mime: &str) -> Option<&'static str> {
    match mime {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "image/heic" => Some("heic"),
        _ => None,
    }
}

/// Checks the structure both apps rely on. Unknown fields are left alone.
pub fn validate_manifest(m: &Value) -> Result<(), String> {
    let obj = m.as_object().ok_or("Manifest ist kein JSON-Objekt.")?;
    if obj.get("schemaVersion").and_then(Value::as_i64) != Some(6) {
        return Err("Nur Backups mit Schema 6 werden unterstützt.".into());
    }
    if let Some(f) = obj.get("format") {
        if f.as_str() != Some("keyboard-manager-zip") {
            return Err("Unbekanntes Backup-Format.".into());
        }
    }
    for kind in KINDS {
        match obj.get(kind) {
            None => {}
            Some(Value::Array(items)) => {
                if items.len() > MAX_ITEMS_PER_KIND {
                    return Err(format!("Zu viele Einträge in „{kind}“."));
                }
                for item in items {
                    let id = item.get("id").and_then(Value::as_str).unwrap_or("");
                    if !is_valid_id(id) {
                        return Err(format!("Ungültige ID „{id}“ in „{kind}“."));
                    }
                }
            }
            Some(_) => return Err(format!("„{kind}“ ist keine Liste.")),
        }
    }
    let photos = obj.get("photos").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    if photos.len() > MAX_PHOTOS {
        return Err("Zu viele Fotos.".into());
    }
    for p in photos {
        photo_file_name(p)?;
    }
    Ok(())
}

/// The managed file name of a photo record, `<id>.<ext>`; rejects anything else.
fn photo_file_name(p: &Value) -> Result<String, String> {
    let id = p.get("id").and_then(Value::as_str).unwrap_or("");
    let mime = p.get("type").and_then(Value::as_str).unwrap_or("");
    let ext = ext_for_mime(mime).ok_or_else(|| format!("Foto „{id}“ hat den unbekannten Typ „{mime}“."))?;
    if !is_valid_id(id) {
        return Err(format!("Ungültige Foto-ID „{id}“."));
    }
    let name = format!("{id}.{ext}");
    if p.get("file").and_then(Value::as_str) != Some(&format!("photos/{name}")) {
        return Err(format!("Foto „{id}“ hat keine passende Datei (eingebettete V1-Fotos werden nicht unterstützt)."));
    }
    Ok(name)
}

pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = File::create(&tmp).map_err(|e| e.to_string())?;
        f.write_all(data).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Writes a ZIP package of text entries (used for XLSX reports), deflated, atomically.
pub fn write_text_zip(dest: &Path, entries: &[(String, String)]) -> Result<(), String> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, text) in entries {
        if name.starts_with('/') || name.split('/').any(|part| part == ".." || part.is_empty()) {
            return Err(format!("Ungültiger Pfad im Paket: {name}"));
        }
        zip.start_file(name.as_str(), opts).map_err(|e| e.to_string())?;
        zip.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    }
    let bytes = zip.finish().map_err(|e| e.to_string())?.into_inner();
    write_atomic(dest, &bytes)
}

pub fn load(root: &Path) -> Result<Value, String> {
    let path = manifest_path(root);
    if !path.exists() {
        return Ok(empty_manifest());
    }
    let data = fs::read(&path).map_err(|e| format!("Bestand konnte nicht gelesen werden: {e}"))?;
    let m: Value = serde_json::from_slice(&data).map_err(|e| format!("Bestand ist beschädigt: {e}"))?;
    validate_manifest(&m)?;
    Ok(m)
}

pub fn save(root: &Path, mut m: Value) -> Result<(), String> {
    validate_manifest(&m)?;
    if let Some(meta) = m.get_mut("meta").and_then(Value::as_object_mut) {
        meta.insert("updatedAt".into(), json!(now_ms()));
    }
    fs::create_dir_all(photos_dir(root)).map_err(|e| e.to_string())?;
    let data = serde_json::to_vec_pretty(&m).map_err(|e| e.to_string())?;
    write_atomic(&manifest_path(root), &data)
}

/// Copies an image into the photo store and returns its photo record.
/// The caller adds the record to the manifest and saves.
pub fn add_photo(root: &Path, src: &Path, owner_type: &str, owner_id: &str) -> Result<Value, String> {
    let size = fs::metadata(src).map_err(|e| e.to_string())?.len();
    if size > MAX_PHOTO_BYTES {
        return Err("Das Foto überschreitet 30 MiB.".into());
    }
    let data = fs::read(src).map_err(|e| e.to_string())?;
    let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("Foto");
    add_photo_data(root, &data, name, owner_type, owner_id)
}

/// Like add_photo for image bytes (pasted from the clipboard). GPS data is removed, as in the macOS app.
pub fn add_photo_data(root: &Path, data: &[u8], name: &str, owner_type: &str, owner_id: &str) -> Result<Value, String> {
    if !matches!(owner_type, "board" | "keycapSet" | "artisanSet" | "switchSet" | "pcb") || !is_valid_id(owner_id) {
        return Err("Ungültiger Eintrag für das Foto.".into());
    }
    if data.len() as u64 > MAX_PHOTO_BYTES {
        return Err("Das Foto überschreitet 30 MiB.".into());
    }
    let (mime, ext) = sniff_image(&data).ok_or("Kein unterstütztes Bild (JPEG, PNG, WebP, GIF, HEIC).")?;
    if mime == "image/heic" {
        let jpeg = crate::heic::to_jpeg(data).map_err(|e| format!("Das HEIC-Foto konnte nicht umgewandelt werden: {e}"))?;
        // Runs through the size check, GPS removal and storing below.
        return add_photo_data(root, &jpeg, name, owner_type, owner_id);
    }
    let smaller = crate::scale::shrink(data);
    let (data, mime, ext) = match &smaller {
        Some(small) => { let (mime, ext) = sniff_image(small).ok_or("Interner Fehler. Die Aktion wurde abgebrochen.")?; (small.as_slice(), mime, ext) }
        None => (data, mime, ext),
    };
    let id = uuid::Uuid::new_v4().to_string();
    fs::create_dir_all(photos_dir(root)).map_err(|e| e.to_string())?;
    write_atomic(&photos_dir(root).join(format!("{id}.{ext}")), &crate::gps::strip_gps(data))?;
    let mut rec = json!({
        "id": id, "ownerType": owner_type, "ownerId": owner_id, "name": name,
        "type": mime, "addedAt": now_ms(), "file": format!("photos/{id}.{ext}")
    });
    if owner_type == "board" {
        rec["boardId"] = json!(owner_id);
    }
    Ok(rec)
}

/// Deletes photo files the saved manifest no longer lists: photos of a deletion that was
/// not undone before the app closed, or files left by a crash between copy and save.
/// Does nothing unless the manifest exists and every photo record is valid.
pub fn prune_orphan_photos(root: &Path) -> Result<usize, String> {
    if !manifest_path(root).exists() {
        return Ok(0);
    }
    let m = load(root)?;
    let mut keep = std::collections::HashSet::new();
    for p in m.get("photos").and_then(Value::as_array).into_iter().flatten() {
        keep.insert(photo_file_name(p)?);
    }
    let Ok(entries) = fs::read_dir(photos_dir(root)) else { return Ok(0) };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_file() && !keep.contains(&name) && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn remove_photo_file(root: &Path, record: &Value) -> Result<(), String> {
    let name = photo_file_name(record)?;
    match fs::remove_file(photos_dir(root).join(name)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Writes a backup; returns whether the macOS app can read it (its limit is 500 MiB).
pub fn export_zip(root: &Path, dest: &Path) -> Result<bool, String> {
    let m = load(root)?;
    let mut manifest = m.clone();
    if let Some(meta) = manifest.get_mut("meta").and_then(Value::as_object_mut) {
        meta.insert("exportedAt".into(), json!(now_ms()));
    }
    let tmp = dest.with_extension("zip.partial");
    let mut total = 0;
    let result = (|| {
        let file = File::create(&tmp).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("manifest.json", opts).map_err(|e| e.to_string())?;
        zip.write_all(&serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for p in m.get("photos").and_then(Value::as_array).into_iter().flatten() {
            let name = photo_file_name(p)?;
            let data = fs::read(photos_dir(root).join(&name)).map_err(|_| format!("Fotodatei „{name}“ fehlt."))?;
            total += data.len() as u64;
            if total > MAX_PHOTO_TOTAL_BYTES {
                return Err("Die Fotos überschreiten zusammen 4 GiB.".into()); // import_zip would refuse the backup
            }
            zip.start_file(format!("photos/{name}"), stored).map_err(|e| e.to_string())?;
            zip.write_all(&data).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|e| e.to_string())?.sync_all().map_err(|e| e.to_string())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, dest).map_err(|e| e.to_string())?;
    Ok(fs::metadata(dest).map_err(|e| e.to_string())?.len() <= MAC_MAX_BYTES)
}

fn read_limited(entry: &mut impl Read, limit: u64) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    // Reading to the end makes the zip crate verify the CRC.
    entry.take(limit + 1).read_to_end(&mut data).map_err(|e| format!("ZIP-Eintrag beschädigt: {e}"))?;
    if data.len() as u64 > limit {
        return Err("ZIP-Eintrag ist zu groß.".into());
    }
    Ok(data)
}

type Backup = (zip::ZipArchive<File>, Value, Vec<u8>, u64);

/// Opens a backup and checks its manifest. Returns the archive, the manifest, its bytes and the file size.
fn open_backup(src: &Path) -> Result<Backup, String> {
    let size = fs::metadata(src).map_err(|e| e.to_string())?.len();
    if size == 0 || size > MAX_ARCHIVE_BYTES {
        return Err("Die Datei ist leer oder größer als 4 GiB.".into());
    }
    let mut archive = zip::ZipArchive::new(File::open(src).map_err(|e| e.to_string())?)
        .map_err(|e| format!("Keine gültige ZIP-Datei: {e}"))?;
    if archive.len() > MAX_PHOTOS + 1 {
        return Err("Das Backup enthält zu viele Dateien.".into());
    }

    let manifest_data = {
        let mut entry = archive.by_name("manifest.json").map_err(|_| "manifest.json fehlt im Backup.")?;
        if entry.size() > MAX_MANIFEST_BYTES {
            return Err("manifest.json ist größer als 10 MiB.".into());
        }
        read_limited(&mut entry, MAX_MANIFEST_BYTES)?
    };
    let manifest: Value = serde_json::from_slice(&manifest_data).map_err(|e| format!("manifest.json ist ungültig: {e}"))?;
    validate_manifest(&manifest)?;
    Ok((archive, manifest, manifest_data, size))
}

/// Reads and checks every photo of a backup and hands it to `keep`.
fn backup_photos(archive: &mut zip::ZipArchive<File>, manifest: &Value, mut keep: impl FnMut(&str, &[u8]) -> Result<(), String>) -> Result<(), String> {
    let mut total = 0u64;
    for p in manifest.get("photos").and_then(Value::as_array).into_iter().flatten() {
        let name = photo_file_name(p)?;
        let mut entry = archive.by_name(&format!("photos/{name}")).map_err(|_| format!("Fotodatei „{name}“ fehlt im Backup."))?;
        let data = read_limited(&mut entry, MAX_PHOTO_BYTES)?;
        total += data.len() as u64;
        if total > MAX_PHOTO_TOTAL_BYTES {
            return Err("Die Fotos überschreiten zusammen 4 GiB.".into());
        }
        let declared = p.get("type").and_then(Value::as_str).unwrap_or("");
        if sniff_image(&data).map(|(mime, _)| mime) != Some(declared) {
            return Err(format!("„{name}“ ist kein Bild vom angegebenen Typ."));
        }
        keep(&name, &data)?;
    }
    Ok(())
}

/// Checks a backup as completely as a restore would, without changing anything, and tells what it holds.
pub fn inspect_zip(src: &Path) -> Result<Value, String> {
    let (mut archive, manifest, _, size) = open_backup(src)?;
    backup_photos(&mut archive, &manifest, |_, _| Ok(()))?;
    let count = |key: &str| manifest.get(key).and_then(Value::as_array).map_or(0, Vec::len);
    let meta = manifest.get("meta");
    Ok(json!({
        "boards": count("boards"), "keycapSets": count("keycapSets"), "artisanSets": count("artisanSets"),
        "switchSets": count("switchSets"), "pcbs": count("pcbs"), "photos": count("photos"),
        "version": meta.and_then(|m| m.get("version")).and_then(Value::as_str),
        "createdAt": meta.and_then(|m| m.get("exportedAt").or_else(|| m.get("updatedAt"))).and_then(Value::as_i64),
        "bytes": size,
    }))
}

/// Validates a backup completely, then replaces Current with it.
/// The previous Current is moved to Backups/before-import-<millis>; its path is returned beside the manifest.
pub fn import_zip(root: &Path, src: &Path) -> Result<(Value, Option<PathBuf>), String> {
    let (mut archive, manifest, manifest_data, _) = open_backup(src)?;
    let staging = root.join(format!("import-staging-{}", now_ms()));
    let result = (|| {
        fs::create_dir_all(staging.join("photos")).map_err(|e| e.to_string())?;
        backup_photos(&mut archive, &manifest, |name, data| fs::write(staging.join("photos").join(name), data).map_err(|e| e.to_string()))?;
        write_atomic(&staging.join("manifest.json"), &manifest_data)?;

        let current = current_dir(root);
        let previous = root.join("Backups").join(format!("before-import-{}", now_ms()));
        let replaces = current.exists();
        if replaces {
            fs::create_dir_all(root.join("Backups")).map_err(|e| e.to_string())?;
            fs::rename(&current, &previous).map_err(|e| e.to_string())?;
        }
        fs::rename(&staging, &current).map_err(|e| {
            // Put the old collection back; otherwise the app would show an empty one.
            if replaces {
                let _ = fs::rename(&previous, &current);
            }
            e.to_string()
        })?;
        Ok(replaces.then_some(previous))
    })();
    match result {
        Ok(previous) => Ok((manifest, previous)),
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            Err(e)
        }
    }
}

// ---------- automatic backups (like the macOS app: at most daily, keep 7) ----------

pub const AUTO_BACKUPS_KEPT: usize = 7;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

pub fn auto_backups_dir(root: &Path) -> PathBuf {
    root.join("Backups").join("Automatic")
}

/// Automatic backups as (created millis, path), newest first.
pub fn auto_backups(root: &Path) -> Vec<(i64, PathBuf)> {
    backups_in(&auto_backups_dir(root))
}

fn backups_in(dir: &Path) -> Vec<(i64, PathBuf)> {
    let mut list: Vec<(i64, PathBuf)> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let ms = name.strip_prefix("auto-")?.strip_suffix(".zip")?.parse().ok()?;
            Some((ms, e.path()))
        })
        .collect();
    list.sort_by(|a, b| b.0.cmp(&a.0));
    list
}

fn manifest_in_zip(path: &Path) -> Result<Value, String> {
    let mut zip = zip::ZipArchive::new(File::open(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let mut entry = zip.by_name("manifest.json").map_err(|e| e.to_string())?;
    let mut m: Value = serde_json::from_slice(&read_limited(&mut entry, MAX_MANIFEST_BYTES)?).map_err(|e| e.to_string())?;
    if let Some(meta) = m.get_mut("meta").and_then(Value::as_object_mut) {
        meta.remove("exportedAt");
    }
    Ok(m)
}

/// Backs up the collection in `root` to the automatic backups of `local`, the app folder of this computer.
/// Writes a backup when the newest one is a day old (`force`: at any age) and the data changed since.
/// Returns whether a backup was written.
pub fn auto_backup(root: &Path, local: &Path, now: i64, force: bool) -> Result<bool, String> {
    if !manifest_path(root).exists() {
        return Ok(false);
    }
    let existing = auto_backups(local);
    if let Some((newest, path)) = existing.first() {
        if (!force && now - newest < DAY_MS) || manifest_in_zip(path).ok() == Some(load(root)?) {
            return Ok(false);
        }
    }
    fs::create_dir_all(auto_backups_dir(local)).map_err(|e| e.to_string())?;
    export_zip(root, &auto_backups_dir(local).join(format!("auto-{now}.zip")))?;
    for (_, old) in auto_backups(local).into_iter().skip(AUTO_BACKUPS_KEPT) {
        let _ = fs::remove_file(old);
    }
    Ok(true)
}

/// The daily backup while the app is in use, so it never delays the start. `root` returns the folder in use.
/// The manifest is read once, so a backup is always consistent. It only fails when a photo was deleted, a backup
/// restored or the folder switched meanwhile; then it starts over.
pub fn background_backup(root: impl Fn() -> Result<PathBuf, String>, local: &Path, now: i64) -> Result<bool, String> {
    let state = || root().map(|r| (fs::read(manifest_path(&r)).ok(), r));
    let mut before = state()?;
    for _ in 0..2 {
        let result = auto_backup(&before.1, local, now, false);
        let after = state()?;
        if result.is_ok() || after == before {
            return result;
        }
        before = after;
    }
    auto_backup(&before.1, local, now, false)
}

/// Removes backups that were cut off when the app closed. Only at the start, before a backup runs.
pub fn remove_partial_backups(local: &Path) {
    for entry in fs::read_dir(auto_backups_dir(local)).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("auto-") && name.ends_with(".zip.partial") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

// ---------- second backup location (like the macOS app's "Zweiter Speicherort") ----------
// The folder is a setting of this computer, so it lives next to the data, not in the manifest.

fn settings_path(root: &Path) -> PathBuf {
    root.join("settings.json")
}

fn settings(root: &Path) -> Value {
    fs::read(settings_path(root)).ok().and_then(|d| serde_json::from_slice(&d).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

pub fn save_setting(root: &Path, key: &str, value: Value) -> Result<(), String> {
    let mut v = settings(root);
    v[key] = value;
    write_atomic(&settings_path(root), &serde_json::to_vec_pretty(&v).map_err(|e| e.to_string())?)
}

pub fn setting(root: &Path, key: &str) -> Option<Value> {
    settings(root).get(key).filter(|v| !v.is_null()).cloned()
}

/// Daily backups at startup; on unless switched off.
pub fn automatic_backups(root: &Path) -> bool {
    settings(root).get("automaticBackups").and_then(Value::as_bool).unwrap_or(true)
}

pub fn set_automatic_backups(root: &Path, enabled: bool) -> Result<(), String> {
    save_setting(root, "automaticBackups", json!(enabled))
}

pub fn backup_mirror(root: &Path) -> Option<PathBuf> {
    settings(root).get("backupMirror").and_then(Value::as_str).filter(|s| !s.is_empty()).map(PathBuf::from)
}

pub fn set_backup_mirror(root: &Path, dir: Option<&Path>) -> Result<(), String> {
    save_setting(root, "backupMirror", dir.map_or(Value::Null, |d| json!(d.to_string_lossy())))
}

/// Copies automatic backups missing in the mirror folder there and keeps the newest 7 in it.
/// Returns how many were copied. Other files in the folder are left alone.
pub fn sync_backup_mirror(root: &Path) -> Result<usize, String> {
    let Some(mirror) = backup_mirror(root) else { return Ok(0) };
    if !mirror.is_dir() {
        let path = mirror.display();
        return Err(format!("Der zweite Speicherort ist nicht erreichbar: {path}"));
    }
    if fs::canonicalize(&mirror).ok() == fs::canonicalize(auto_backups_dir(root)).ok() {
        return Ok(0);
    }
    let mut copied = 0;
    for (_, src) in auto_backups(root).into_iter().take(AUTO_BACKUPS_KEPT) {
        let target = mirror.join(src.file_name().unwrap_or_default());
        if target.exists() {
            continue;
        }
        let partial = mirror.join(format!(".{}.partial", target.file_name().unwrap_or_default().to_string_lossy()));
        let result = fs::copy(&src, &partial).and_then(|_| fs::rename(&partial, &target));
        if let Err(e) = result {
            let _ = fs::remove_file(&partial);
            return Err(e.to_string());
        }
        copied += 1;
    }
    for (_, old) in backups_in(&mirror).into_iter().skip(AUTO_BACKUPS_KEPT) {
        let _ = fs::remove_file(old);
    }
    Ok(copied)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];

    fn sample(root: &Path) -> Value {
        let mut m = empty_manifest();
        m["boards"] = json!([{ "id": "b1", "name": "Board", "unknownFutureField": { "keep": true } }]);
        save(root, m).unwrap();
        let src = root.join("in.png");
        fs::write(&src, PNG).unwrap();
        let rec = add_photo(root, &src, "board", "b1").unwrap();
        let mut m = load(root).unwrap();
        m["photos"].as_array_mut().unwrap().push(rec);
        save(root, m).unwrap();
        load(root).unwrap()
    }

    #[test]
    fn roundtrip_keeps_unknown_fields_and_photos() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let original = sample(a.path());
        let zip = a.path().join("backup.zip");
        export_zip(a.path(), &zip).unwrap();
        let imported = import_zip(b.path(), &zip).unwrap().0;
        assert_eq!(imported["boards"], original["boards"]);
        assert_eq!(imported["photos"], original["photos"]);
        let name = photo_file_name(&imported["photos"][0]).unwrap();
        assert_eq!(fs::read(photos_dir(b.path()).join(name)).unwrap(), PNG);
    }

    #[test]
    fn import_moves_previous_data_to_backups() {
        let a = tempfile::tempdir().unwrap();
        sample(a.path());
        let zip = a.path().join("backup.zip");
        export_zip(a.path(), &zip).unwrap();
        let (_, previous) = import_zip(a.path(), &zip).unwrap();
        let backups: Vec<_> = fs::read_dir(a.path().join("Backups")).unwrap().map(|e| e.unwrap().path()).collect();
        assert_eq!(backups, vec![previous.unwrap()]);
        assert!(backups[0].join("manifest.json").is_file());
        // Nothing to keep when there was no collection yet.
        let b = tempfile::tempdir().unwrap();
        assert_eq!(import_zip(b.path(), &zip).unwrap().1, None);
    }

    fn zip_with(entries: &[(&str, &[u8])]) -> tempfile::NamedTempFile {
        let f = tempfile::NamedTempFile::new().unwrap();
        let mut zip = zip::ZipWriter::new(f.reopen().unwrap());
        for (name, data) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        f
    }

    #[test]
    fn rejects_wrong_schema_and_traversal() {
        let root = tempfile::tempdir().unwrap();
        let bad_schema = zip_with(&[("manifest.json", br#"{"schemaVersion":5}"#)]);
        assert!(import_zip(root.path(), bad_schema.path()).is_err());

        let traversal = br#"{"schemaVersion":6,"photos":[{"id":"../x","type":"image/png","file":"photos/../x.png"}]}"#;
        let z = zip_with(&[("manifest.json", traversal), ("photos/../x.png", PNG)]);
        assert!(import_zip(root.path(), z.path()).is_err());

        let fake = br#"{"schemaVersion":6,"photos":[{"id":"p1","type":"image/png","file":"photos/p1.png"}]}"#;
        let z = zip_with(&[("manifest.json", fake), ("photos/p1.png", b"not an image")]);
        assert!(import_zip(root.path(), z.path()).is_err());

        assert!(!current_dir(root.path()).exists(), "failed imports must not touch Current");
    }

    #[test]
    fn rejects_non_image_photo() {
        let root = tempfile::tempdir().unwrap();
        let src = root.path().join("x.txt");
        fs::write(&src, b"hello").unwrap();
        assert!(add_photo(root.path(), &src, "board", "b1").is_err());
    }

    /// testdata/rotated-gps.heic: 96x64 as stored, EXIF orientation 6 and GPS, made with sips and exiftool.
    #[test]
    fn heic_becomes_upright_jpeg_without_gps() {
        let root = tempfile::tempdir().unwrap();
        let rec = add_photo_data(root.path(), include_bytes!("testdata/rotated-gps.heic"), "IMG_1.HEIC", "board", "b1").unwrap();
        assert_eq!(rec["type"], "image/jpeg");
        let jpeg = fs::read(root.path().join("Current").join(rec["file"].as_str().unwrap())).unwrap();
        assert_eq!(sniff_image(&jpeg), Some(("image/jpeg", "jpg")));
        let sof = jpeg.windows(4).position(|w| w == [0xFF, 0xC0, 0, 17]).unwrap();
        assert_eq!(&jpeg[sof + 5..sof + 9], &[0, 96, 0, 64], "height and width after rotation");
        let has = |needle: &[u8]| jpeg.windows(needle.len()).any(|w| w == needle);
        assert!(has(b"Exif\0\0") && has(b"TestCam") && has(b"ICC_PROFILE\0"));
        assert!(!has(&[0x88, 0x25]) && !has(&[0x25, 0x88]), "no GPS pointer");

        let err = add_photo_data(root.path(), b"\0\0\0\x18ftypheic broken", "x.heic", "board", "b1").unwrap_err();
        assert!(err.starts_with("Das HEIC-Foto konnte nicht umgewandelt werden: "));
        assert_eq!(fs::read_dir(photos_dir(root.path())).unwrap().count(), 1, "nothing stored for a broken file");
    }

    /// Run with KM_REAL_BACKUP=<zip from the macOS app> cargo test -- --ignored
    #[test]
    #[ignore]
    fn real_macos_backup_roundtrips() {
        let src = std::path::PathBuf::from(std::env::var("KM_REAL_BACKUP").unwrap());
        let a = tempfile::tempdir().unwrap();
        let original: Value = {
            let mut z = zip::ZipArchive::new(File::open(&src).unwrap()).unwrap();
            let mut e = z.by_name("manifest.json").unwrap();
            serde_json::from_slice(&read_limited(&mut e, MAX_MANIFEST_BYTES).unwrap()).unwrap()
        };
        import_zip(a.path(), &src).unwrap();
        let out = a.path().join("out.zip");
        export_zip(a.path(), &out).unwrap();
        let b = tempfile::tempdir().unwrap();
        let mut again = import_zip(b.path(), &out).unwrap().0;
        again["meta"].as_object_mut().unwrap().remove("exportedAt");
        let mut expected = original.clone();
        expected["meta"].as_object_mut().unwrap().remove("exportedAt");
        assert_eq!(again, expected);
        let mut z1 = zip::ZipArchive::new(File::open(&src).unwrap()).unwrap();
        let mut z2 = zip::ZipArchive::new(File::open(&out).unwrap()).unwrap();
        for p in original["photos"].as_array().unwrap() {
            let name = format!("photos/{}", photo_file_name(p).unwrap());
            let d1 = read_limited(&mut z1.by_name(&name).unwrap(), MAX_PHOTO_BYTES).unwrap();
            let d2 = read_limited(&mut z2.by_name(&name).unwrap(), MAX_PHOTO_BYTES).unwrap();
            assert_eq!(d1, d2, "{name}");
        }
    }

    /// Writes a backup from an existing data folder, for checking it in the macOS app:
    /// KM_EXPORT_ROOT=<dir containing Current/> KM_EXPORT_OUT=<zip> cargo test export_from_env -- --ignored
    #[test]
    #[ignore]
    fn export_from_env() {
        let root = std::path::PathBuf::from(std::env::var("KM_EXPORT_ROOT").unwrap());
        export_zip(&root, Path::new(&std::env::var("KM_EXPORT_OUT").unwrap())).unwrap();
    }

    #[test]
    fn text_zip_roundtrips_and_rejects_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("r.xlsx");
        let entries = vec![("[Content_Types].xml".to_string(), "<a>ä</a>".to_string()), ("xl/workbook.xml".into(), "<b/>".into())];
        write_text_zip(&dest, &entries).unwrap();
        let mut zip = zip::ZipArchive::new(File::open(&dest).unwrap()).unwrap();
        let mut text = String::new();
        zip.by_name("[Content_Types].xml").unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "<a>ä</a>");
        assert!(write_text_zip(&dest, &[("../x".into(), String::new())]).is_err());
    }

    #[test]
    fn prunes_only_unlisted_photo_files() {
        let dir = tempfile::tempdir().unwrap();
        let fresh = dir.path().join("fresh");
        fs::create_dir_all(photos_dir(&fresh)).unwrap();
        fs::write(photos_dir(&fresh).join("x.png"), PNG).unwrap();
        assert_eq!(prune_orphan_photos(&fresh).unwrap(), 0, "no manifest: keep everything");
        let m = sample(dir.path());
        fs::write(photos_dir(dir.path()).join("held.png"), PNG).unwrap();
        assert_eq!(prune_orphan_photos(dir.path()).unwrap(), 1);
        let kept = photo_file_name(&m["photos"][0]).unwrap();
        assert!(photos_dir(dir.path()).join(kept).exists());
        assert!(!photos_dir(dir.path()).join("held.png").exists());
    }

    #[test]
    fn backup_mirror_copies_missing_and_keeps_seven() {
        let root = tempfile::tempdir().unwrap();
        let mirror = tempfile::tempdir().unwrap();
        let r = root.path();
        sample(r);
        assert_eq!(sync_backup_mirror(r).unwrap(), 0, "no mirror set");
        set_backup_mirror(r, Some(mirror.path())).unwrap();
        assert_eq!(backup_mirror(r).as_deref(), Some(mirror.path()));
        fs::write(mirror.path().join("notes.txt"), "mine").unwrap();
        for ms in [1, 2] {
            fs::create_dir_all(auto_backups_dir(r)).unwrap();
            fs::write(auto_backups_dir(r).join(format!("auto-{ms}.zip")), "zip").unwrap();
        }
        assert_eq!(sync_backup_mirror(r).unwrap(), 2);
        assert_eq!(sync_backup_mirror(r).unwrap(), 0, "already there");
        for ms in 10..20 {
            fs::write(mirror.path().join(format!("auto-{ms}.zip")), "old").unwrap();
        }
        sync_backup_mirror(r).unwrap();
        let left: Vec<i64> = backups_in(mirror.path()).into_iter().map(|(ms, _)| ms).collect();
        assert_eq!(left, vec![19, 18, 17, 16, 15, 14, 13]);
        assert!(mirror.path().join("notes.txt").exists());
        set_backup_mirror(r, Some(&mirror.path().join("gone"))).unwrap();
        assert!(sync_backup_mirror(r).unwrap_err().contains("nicht erreichbar"));
        set_backup_mirror(r, None).unwrap();
        assert_eq!(backup_mirror(r), None);
    }

    #[test]
    fn photos_lose_gps_when_added() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        let tiff = b"II*\0\x08\0\0\0\x01\0\x25\x88\x04\0\x01\0\0\0\x1a\0\0\0\0\0\0\0\x01\0\x02\0\x05\0\x01\0\0\0\x2c\0\0\0\0\0\0\0\xa1\xb2\xc3\xd4\xa1\xb2\xc3\xd4";
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE1];
        jpg.extend(((tiff.len() + 8) as u16).to_be_bytes());
        jpg.extend(b"Exif\0\0");
        jpg.extend(tiff);
        jpg.extend([0xFF, 0xDA, 0, 2, 0xFF, 0xD9]);
        let rec = add_photo_data(r, &jpg, "paste.jpg", "board", "b1").unwrap();
        let stored = fs::read(r.join("Current").join(rec["file"].as_str().unwrap())).unwrap();
        assert_eq!(stored.len(), jpg.len());
        assert!(!stored.windows(4).any(|w| w == [0xa1, 0xb2, 0xc3, 0xd4]));
        assert_eq!(rec["name"], "paste.jpg");
    }

    #[test]
    fn manual_backup_ignores_the_day_but_not_unchanged_data() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        sample(r);
        assert!(auto_backup(r, r, 1000, false).unwrap());
        assert!(!auto_backup(r, r, 2000, true).unwrap(), "unchanged: would only push out an older state");
        let mut m = load(r).unwrap();
        m["boards"][0]["name"] = json!("Renamed");
        save(r, m).unwrap();
        assert!(!auto_backup(r, r, 3000, false).unwrap());
        assert!(auto_backup(r, r, 3000, true).unwrap());
    }

    #[test]
    fn backup_settings_do_not_overwrite_each_other() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        assert!(automatic_backups(r), "on by default");
        set_backup_mirror(r, Some(Path::new("/mirror"))).unwrap();
        set_automatic_backups(r, false).unwrap();
        assert!(!automatic_backups(r));
        assert_eq!(backup_mirror(r), Some(PathBuf::from("/mirror")));
        fs::write(settings_path(r), "broken").unwrap();
        assert!(automatic_backups(r) && backup_mirror(r).is_none());
    }

    #[test]
    fn auto_backup_daily_only_when_changed_and_keeps_seven() {
        let root = tempfile::tempdir().unwrap();
        let r = root.path();
        assert!(!auto_backup(r, r, 0, false).unwrap(), "no data, no backup");
        sample(r);
        assert!(auto_backup(r, r, DAY_MS, false).unwrap());
        assert!(!auto_backup(r, r, DAY_MS + 1000, false).unwrap(), "less than a day");
        assert!(!auto_backup(r, r, 3 * DAY_MS, false).unwrap(), "unchanged data");
        for day in 4..14 {
            let mut m = load(r).unwrap();
            m["boards"][0]["name"] = json!(format!("Board {day}"));
            save(r, m).unwrap();
            assert!(auto_backup(r, r, day * DAY_MS, false).unwrap());
        }
        let list = auto_backups(r);
        assert_eq!(list.len(), AUTO_BACKUPS_KEPT);
        assert_eq!(list[0].0, 13 * DAY_MS);
        // A kept backup restores like any other.
        let other = tempfile::tempdir().unwrap();
        assert_eq!(import_zip(other.path(), &list[0].1).unwrap().0["boards"][0]["name"], "Board 13");
    }

    /// Writes about 1 GB: cargo test -- --ignored large_collection
    #[test]
    #[ignore]
    fn a_backup_of_a_large_collection_can_be_restored() {
        let dir = tempfile::tempdir().unwrap();
        let mut m = empty_manifest();
        let mut data = vec![7u8; MAX_PHOTO_BYTES as usize];
        data[..3].copy_from_slice(&[0xFF, 0xD8, 0xFF]);
        fs::create_dir_all(photos_dir(dir.path())).unwrap();
        let ids: Vec<String> = (0..18).map(|n| format!("p{n}")).collect();
        m["boards"] = json!([{ "id": "b1", "name": "Big", "photoIds": ids }]);
        m["photos"] = ids.iter().map(|id| {
            fs::write(photos_dir(dir.path()).join(format!("{id}.jpg")), &data).unwrap();
            json!({ "id": id, "ownerType": "board", "ownerId": "b1", "name": id, "type": "image/jpeg", "file": format!("photos/{id}.jpg") })
        }).collect();
        save(dir.path(), m).unwrap();
        let zip = dir.path().join("b.zip");
        assert!(!export_zip(dir.path(), &zip).unwrap(), "too large for the macOS app");
        import_zip(dir.path(), &zip).unwrap();
    }

    #[test]
    fn large_photos_are_stored_smaller() {
        let dir = tempfile::tempdir().unwrap();
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2400, 1200).write_to(&mut png, image::ImageFormat::Png).unwrap();
        let rec = add_photo_data(dir.path(), png.get_ref(), "big.png", "board", "b1").unwrap();
        assert_eq!(rec["type"], "image/png");
        let stored = image::open(dir.path().join("Current").join(rec["file"].as_str().unwrap())).unwrap();
        assert_eq!((stored.width(), stored.height()), (1920, 960));
    }

    #[test]
    fn a_background_backup_starts_over_when_the_collection_changed() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        let mut m = empty_manifest();
        m["boards"] = json!([{ "id": "b1", "name": "One", "photoIds": ["p1"] }]);
        m["photos"] = json!([{ "id": "p1", "ownerType": "board", "ownerId": "b1", "name": "p1", "type": "image/png", "file": "photos/p1.png" }]);
        save(r, m).unwrap();
        // The photo is gone and nothing changed: a real error, not hidden by trying again.
        assert!(background_backup(|| Ok(r.to_path_buf()), r, 1).is_err());
        // The photo is gone because its entry was deleted while the backup ran.
        let calls = std::cell::Cell::new(0);
        let deleted_meanwhile = || {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                save(r, empty_manifest()).unwrap();
            }
            Ok(r.to_path_buf())
        };
        assert!(background_backup(deleted_meanwhile, r, 1).unwrap());
        assert_eq!(auto_backups(r).len(), 1);
    }

    #[test]
    fn cut_off_backups_are_removed_and_others_kept() {
        let dir = tempfile::tempdir().unwrap();
        let backups = auto_backups_dir(dir.path());
        fs::create_dir_all(&backups).unwrap();
        for name in ["auto-1.zip", "auto-2.zip.partial", "mine.zip.partial"] {
            fs::write(backups.join(name), b"x").unwrap();
        }
        remove_partial_backups(dir.path());
        let mut left: Vec<_> = fs::read_dir(&backups).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["auto-1.zip", "mine.zip.partial"]);
    }

    #[test]
    fn inspecting_a_backup_tells_its_content_and_changes_nothing() {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let mut m = empty_manifest();
        m["boards"] = json!([{ "id": "b1", "name": "One", "photoIds": [] }, { "id": "b2", "name": "Two", "photoIds": [] }]);
        save(a.path(), m).unwrap();
        add_photo_data(a.path(), PNG, "p.png", "board", "b1").map(|rec| {
            let mut m = load(a.path()).unwrap();
            m["photos"] = json!([rec]);
            save(a.path(), m).unwrap();
        }).unwrap();
        let zip = b.path().join("b.zip");
        export_zip(a.path(), &zip).unwrap();
        let info = inspect_zip(&zip).unwrap();
        assert_eq!((info["boards"].as_u64(), info["photos"].as_u64(), info["pcbs"].as_u64()), (Some(2), Some(1), Some(0)));
        assert!(info["createdAt"].as_i64().unwrap() > 0 && info["bytes"].as_u64().unwrap() > 0);
        assert!(!current_dir(b.path()).exists(), "nothing was restored");
        // A damaged photo is found before anything is replaced.
        let mut bad = zip::ZipWriter::new(File::create(b.path().join("bad.zip")).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        bad.start_file("manifest.json", opts).unwrap();
        bad.write_all(&fs::read(manifest_path(a.path())).unwrap()).unwrap();
        bad.finish().unwrap();
        assert!(inspect_zip(&b.path().join("bad.zip")).unwrap_err().contains("fehlt im Backup"));
    }
}
