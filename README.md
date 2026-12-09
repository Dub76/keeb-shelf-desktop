# Keeb Shelf Desktop (Windows/Linux)

Tauri-App neben der macOS-App [Keeb Shelf](https://github.com/Dub76/keeb-shelf). Speichert im ZIP-Backup-Format Schema 6, Austausch mit der macOS-App über Backups.

Bis Version 0.6.0 lag die App im Ordner `desktop/` von `Dub76/keeb-shelf`; die Historie ist übernommen. Ab 0.6.0 sucht die App hier nach Updates.

## Entwickeln

Voraussetzungen: Node 24+, Rust stable, unter Linux `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`.

```bash
npm ci
npm run tauri dev
```

## Tests

```bash
node --test src/*.test.ts
cd src-tauri && cargo test
# Rundlauf mit einem echten macOS-Backup:
KM_REAL_BACKUP=/pfad/zum/backup.zip cargo test -- --ignored
```

## Installer und Releases

GitHub Actions (`.github/workflows/desktop.yml`) baut `.msi`/`.exe` (Windows) und `.AppImage`/`.deb` (Linux) als Artefakte.
Ein Tag `desktop-vX.Y.Z` veröffentlicht sie als Release samt `SHA256SUMS.txt`; der Tag muss zur `version` in `src-tauri/tauri.conf.json` passen
(auch `package.json` und `src-tauri/Cargo.toml` anheben, danach `npm install` und `cargo update -p keyboard-manager-desktop`).
Lokal: `npx tauri build` auf dem jeweiligen System.

Datenordner: Windows `%APPDATA%\de.r3d42.KeyboardManagerDesktop`, Linux `~/.local/share/de.r3d42.KeyboardManagerDesktop`.
Vor jedem Import liegt der alte Bestand unter `Backups/before-import-<Zeit>`.

## Lizenz

GPL-3.0-or-later, siehe [LICENSE](LICENSE) und [LICENSING.md](LICENSING.md). Die App ist ein Port des Forks
[Dub76/keeb-shelf](https://github.com/Dub76/keeb-shelf) von [r3d42-git/keyboard-manager-new](https://github.com/r3d42-git/keyboard-manager-new);
[LICENSE-MIT](LICENSE-MIT) gilt für die früher MIT-lizenzierten Teile.
