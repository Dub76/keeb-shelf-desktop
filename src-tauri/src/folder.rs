//! Data folder chosen by the user, for example in a cloud folder shared by two computers.
//!
//! Settings and automatic backups always stay in the local app folder, so they survive a damaged or
//! unreachable data folder. Like in the macOS app, only one computer should work at a time.

use crate::store;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const UNREACHABLE: &str = "Der Datenordner ist nicht erreichbar oder noch nicht synchronisiert.";

pub fn data_folder(local: &Path) -> PathBuf {
    store::setting(local, "dataFolder").and_then(|v| v.as_str().map(PathBuf::from)).unwrap_or_else(|| local.to_path_buf())
}

fn same(a: &Path, b: &Path) -> bool {
    a == b || matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

/// A chosen folder must hold a collection. Without this check a missing drive would look like an
/// empty collection, and saving would then create a second one.
pub fn check(data: &Path, local: &Path) -> Result<(), String> {
    if data == local || store::manifest_path(data).is_file() { Ok(()) } else { Err(UNREACHABLE.into()) }
}

fn copy_collection(from: &Path, to: &Path) -> Result<(), String> {
    let copy = || -> std::io::Result<()> {
        fs::create_dir_all(store::photos_dir(to))?;
        if let Ok(photos) = fs::read_dir(store::photos_dir(from)) {
            for photo in photos {
                let photo = photo?;
                if photo.path().is_file() {
                    fs::copy(photo.path(), store::photos_dir(to).join(photo.file_name()))?;
                }
            }
        }
        // Last, because the manifest is what makes the folder a collection.
        fs::copy(store::manifest_path(from), store::manifest_path(to)).map(|_| ())
    };
    copy().map_err(|e| {
        let _ = fs::remove_dir_all(store::current_dir(to)); // did not exist before
        e.to_string()
    })
}

/// Moves the app from the folder `from` to `to`. A collection already in `to` is used as is (the second
/// computer); otherwise the current one is copied there. The local collection is parked in "Backups" when
/// it is left, so switching back never picks up an outdated one. A shared folder keeps its collection.
pub fn switch(from: &Path, to: &Path, local: &Path, now: i64) -> Result<(), String> {
    if same(from, to) {
        return Err("Dieser Ordner wird bereits verwendet.".into());
    }
    if !to.is_dir() {
        return Err("Der gewählte Ordner ist nicht erreichbar.".into());
    }
    let real = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if real(to) != real(local) && (real(to).starts_with(real(from)) || real(to).starts_with(real(local))) {
        return Err("Der neue Datenordner darf nicht im bisherigen Datenordner liegen.".into());
    }
    let source = check(from, local).and_then(|_| store::load(from));
    if source.is_ok() {
        store::auto_backup(from, local, now, true)?;
    }
    if store::manifest_path(to).is_file() {
        store::load(to)?;
    } else if store::current_dir(to).exists() {
        return Err("Der Ordner enthält einen Ordner „Current“ ohne Bestand dieser App. Bitte einen anderen oder leeren Ordner wählen.".into());
    } else {
        match source {
            Ok(_) if store::manifest_path(from).is_file() => copy_collection(from, to)?,
            Ok(empty) => store::save(to, empty)?,
            // The shared folder is gone: go on locally with the newest backup of this computer.
            Err(_) if same(to, local) => match store::auto_backups(local).first() {
                Some((_, backup)) => { store::import_zip(local, backup)?; }
                None => store::save(local, store::empty_manifest())?,
            },
            Err(e) => return Err(e),
        }
    }
    let parked = local.join("Backups").join(format!("before-folder-switch-{now}"));
    let parks = same(from, local) && store::current_dir(local).exists();
    if parks {
        fs::create_dir_all(local.join("Backups")).map_err(|e| e.to_string())?;
        fs::rename(store::current_dir(local), &parked).map_err(|e| e.to_string())?;
    }
    let setting = if same(to, local) { Value::Null } else { json!(to.to_string_lossy()) };
    store::save_setting(local, "dataFolder", setting).inspect_err(|_| {
        if parks {
            let _ = fs::rename(&parked, store::current_dir(local));
        }
    })
}

// ---------- note which computer has the folder open ----------
// It travels with the shared folder and only warns, because cloud services deliver it with a delay.

fn note_path(data: &Path) -> PathBuf {
    data.join("in-use.json")
}

fn device_id(local: &Path) -> String {
    if let Some(id) = store::setting(local, "deviceId").and_then(|v| v.as_str().map(String::from)) {
        return id;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let _ = store::save_setting(local, "deviceId", json!(id));
    id
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME").ok()
        .or_else(|| fs::read_to_string("/etc/hostname").ok())
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Computer".into())
}

fn note(data: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(note_path(data)).ok()?).ok()
}

/// The other computer that has the folder open, as { name, since }. A note of this one (crash) does not count.
pub fn other_holder(data: &Path, local: &Path) -> Option<Value> {
    let note = note(data)?;
    let id = note.get("deviceId")?.as_str()?;
    (id != device_id(local)).then(|| json!({ "name": note["name"].as_str().unwrap_or("?"), "since": note["since"].as_i64().unwrap_or(0) }))
}

pub fn claim(data: &Path, local: &Path) {
    if data != local && data.is_dir() {
        let note = json!({ "deviceId": device_id(local), "name": computer_name(), "since": store::now_ms() });
        let _ = store::write_atomic(&note_path(data), note.to_string().as_bytes());
    }
}

pub fn release(data: &Path, local: &Path) {
    if data != local && note(data).is_some_and(|n| n["deviceId"] == json!(device_id(local))) {
        let _ = fs::remove_file(note_path(data));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(root: &Path, name: &str) {
        let mut m = store::empty_manifest();
        m["boards"] = json!([{ "id": "b1", "name": name }]);
        store::save(root, m).unwrap();
    }
    fn name(root: &Path) -> String {
        store::load(root).unwrap()["boards"][0]["name"].as_str().unwrap_or("").to_string()
    }
    fn dirs() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let (local, shared) = (t.path().join("local"), t.path().join("shared"));
        fs::create_dir_all(&local).unwrap();
        fs::create_dir_all(&shared).unwrap();
        (t, local, shared)
    }

    #[test]
    fn there_and_back_keeps_the_newest_collection() {
        let (_t, local, shared) = dirs();
        named(&local, "old");
        fs::write(store::photos_dir(&local).join("p1.jpg"), b"photo").unwrap();
        assert_eq!(data_folder(&local), local);
        switch(&local, &shared, &local, 1).unwrap();
        assert_eq!(data_folder(&local), shared);
        assert_eq!(name(&shared), "old");
        assert_eq!(fs::read(store::photos_dir(&shared).join("p1.jpg")).unwrap(), b"photo");
        assert!(!store::current_dir(&local).exists());
        assert!(local.join("Backups/before-folder-switch-1/manifest.json").is_file());

        named(&shared, "new");
        switch(&shared, &local, &local, 2).unwrap();
        assert_eq!(data_folder(&local), local);
        assert_eq!(name(&local), "new");
        assert_eq!(name(&shared), "new", "the other computer still finds its collection");
    }

    #[test]
    fn second_computer_uses_the_shared_collection() {
        let (_t, local, shared) = dirs();
        named(&local, "mine");
        named(&shared, "shared");
        switch(&local, &shared, &local, 1).unwrap();
        assert_eq!(name(&shared), "shared");
        assert!(!store::current_dir(&local).exists());
        assert_eq!(store::auto_backups(&local).len(), 1, "the own collection was backed up");
    }

    #[test]
    fn a_new_collection_is_stored_too() {
        let (_t, local, shared) = dirs();
        switch(&local, &shared, &local, 1).unwrap();
        assert!(check(&shared, &local).is_ok());
    }

    #[test]
    fn refuses_unsuitable_folders_and_changes_nothing() {
        let (t, local, shared) = dirs();
        named(&local, "mine");
        let inside = local.join("sub");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir_all(store::current_dir(&shared)).unwrap(); // data folder of the macOS app
        let broken = t.path().join("broken");
        fs::create_dir_all(store::current_dir(&broken)).unwrap();
        fs::write(store::manifest_path(&broken), b"{").unwrap();
        for to in [&local, &inside, &shared, &broken, &t.path().join("missing")] {
            assert!(switch(&local, to, &local, 1).is_err(), "{to:?}");
        }
        assert_eq!(data_folder(&local), local);
        assert_eq!(name(&local), "mine");
    }

    #[test]
    fn a_missing_folder_is_an_error_and_the_backup_helps() {
        let (_t, local, shared) = dirs();
        named(&local, "mine");
        switch(&local, &shared, &local, 1).unwrap();
        let gone = shared.with_file_name("gone");
        fs::rename(&shared, &gone).unwrap();
        assert!(check(&shared, &local).is_err());
        switch(&shared, &local, &local, 2).unwrap();
        assert_eq!(name(&local), "mine");
        assert_eq!(name(&gone), "mine");
    }

    #[test]
    fn only_notes_of_other_computers_count() {
        let (t, local, shared) = dirs();
        let other = t.path().join("other");
        fs::create_dir_all(&other).unwrap();
        claim(&shared, &local);
        assert!(other_holder(&shared, &local).is_none());
        assert!(other_holder(&shared, &other).is_some());
        release(&shared, &other);
        assert!(other_holder(&shared, &other).is_some(), "only the holder removes its note");
        release(&shared, &local);
        assert!(other_holder(&shared, &other).is_none());
        claim(&local, &local);
        assert!(!note_path(&local).exists());
    }
}
