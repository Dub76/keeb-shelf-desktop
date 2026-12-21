//! Downloads the installer of a new version and checks it against the published SHA-256 sums.

use crate::download;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::utils::config::BundleType;

const RELEASES: &str = "https://github.com/Dub76/keeb-shelf-desktop/releases/download";
const MAX_INSTALLER_BYTES: u64 = 300 * 1024 * 1024;

/// Asset of the same kind as the installed app, so an update never installs a second copy beside it.
/// None for a build that did not come from an installer; the page then opens the release page.
fn asset_name(version: &str, bundle: Option<BundleType>) -> Option<String> {
    let suffix = match bundle? {
        BundleType::Nsis => "x64-setup.exe",
        BundleType::Msi => "x64_en-US.msi",
        BundleType::Deb => "amd64.deb",
        BundleType::AppImage => "amd64.AppImage",
        _ => return None,
    };
    Some(["Keeb.Shelf", version, suffix].join("_"))
}

fn is_version(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// The checksum of one file from the lines "<sha256>  <name>".
fn checksum<'a>(sums: &'a str, name: &str) -> Option<&'a str> {
    sums.lines()
        .filter_map(|line| line.split_once(char::is_whitespace))
        .find(|(_, file)| file.trim().trim_start_matches('*') == name)
        .map(|(sum, _)| sum)
        .filter(|sum| sum.len() == 64 && sum.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn matches(data: &[u8], sum: &str) -> bool {
    let hash: String = Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect();
    hash.eq_ignore_ascii_case(sum)
}

/// Loads and checks the installer; returns its path, or None if this build has no matching installer.
pub fn download(version: &str, downloads: &Path) -> Result<Option<PathBuf>, String> {
    download_as(version, tauri::utils::platform::bundle_type(), downloads, |url, max| download::file(url, max))
}

fn download_as(version: &str, bundle: Option<BundleType>, downloads: &Path, get: impl Fn(&str, u64) -> Result<Vec<u8>, String>) -> Result<Option<PathBuf>, String> {
    if !is_version(version) {
        return Err("Die Versionsnummer des Updates ist ungültig.".into());
    }
    let Some(name) = asset_name(version, bundle) else { return Ok(None) };
    let base = format!("{RELEASES}/desktop-v{version}");
    let failed = |_| "Das Update konnte nicht geladen werden.".to_string();
    let sums = String::from_utf8(get(&format!("{base}/SHA256SUMS.txt"), 64 * 1024).map_err(failed)?).unwrap_or_default();
    let sum = checksum(&sums, &name).ok_or("Für das Update gibt es keine gültige Prüfsumme.")?;
    let folder = downloads.join("Keeb Shelf Updates");
    let target = folder.join(&name);
    // Already loaded, for example when the user chose to install later.
    if std::fs::read(&target).is_ok_and(|data| matches(&data, sum)) {
        return Ok(Some(target));
    }
    let data = get(&format!("{base}/{name}"), MAX_INSTALLER_BYTES).map_err(failed)?;
    if !matches(&data, sum) {
        return Err("Die Prüfsumme des Updates stimmt nicht. Es wurde nicht gespeichert.".into());
    }
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    crate::store::write_atomic(&target, &data)?;
    Ok(Some(target))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ABC: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    #[test]
    fn picks_the_installer_of_the_same_kind() {
        assert_eq!(asset_name("0.9.0", Some(BundleType::Msi)).unwrap(), "Keeb.Shelf_0.9.0_x64_en-US.msi");
        assert_eq!(asset_name("0.9.0", Some(BundleType::Nsis)).unwrap(), "Keeb.Shelf_0.9.0_x64-setup.exe");
        assert_eq!(asset_name("0.9.0", None), None);
    }

    #[test]
    fn reads_the_checksum_of_the_exact_file() {
        let sums = format!("{}  a.deb.old\n{ABC}  a.deb\nshort  b.deb\n", "0".repeat(64));
        assert_eq!(checksum(&sums, "a.deb"), Some(ABC));
        assert_eq!(checksum(&sums, "b.deb"), None);
        assert_eq!(checksum(&sums, "c.deb"), None);
    }

    #[test]
    fn stores_only_a_file_with_the_published_checksum() {
        let dir = tempfile::tempdir().unwrap();
        let name = "Keeb.Shelf_1.2.3_amd64.deb";
        let run = |body: &'static [u8]| {
            download_as("1.2.3", Some(BundleType::Deb), dir.path(), move |url, _| {
                assert!(url.starts_with("https://github.com/Dub76/keeb-shelf-desktop/releases/download/desktop-v1.2.3/"));
                Ok(if url.ends_with("SHA256SUMS.txt") { format!("{ABC}  {name}\n").into_bytes() } else { body.to_vec() })
            })
        };
        assert!(run(b"changed").unwrap_err().starts_with("Die Prüfsumme"));
        assert!(!dir.path().join("Keeb Shelf Updates").exists());
        let path = run(b"abc").unwrap().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        // The checked file is used again, so the wrong body is not even loaded.
        assert_eq!(run(b"changed").unwrap().unwrap(), path);
        // A file changed on disk is not trusted.
        std::fs::write(&path, b"changed").unwrap();
        assert!(run(b"changed").is_err());
    }

    #[test]
    fn refuses_anything_but_a_version() {
        for v in ["", "1.2", "1.2.x", "1.2.3/../..", "1.2.3.4"] {
            assert!(download_as(v, Some(BundleType::Deb), Path::new("/x"), |_, _| panic!("no request")).is_err(), "{v}");
        }
    }

    /// Needs the network: cargo test -- --ignored published_release
    #[test]
    #[ignore]
    fn published_release() {
        let dir = tempfile::tempdir().unwrap();
        for bundle in [BundleType::Nsis, BundleType::Msi, BundleType::Deb] {
            let path = download_as("0.8.0", Some(bundle), dir.path(), |u, m| download::file(u, m)).unwrap().unwrap();
            assert!(path.metadata().unwrap().len() > 1_000_000);
        }
    }
}
