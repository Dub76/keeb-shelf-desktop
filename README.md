<p align="center">
  <img src=".github/assets/icon.png" width="128" height="128" alt="Keeb Shelf App-Icon">
</p>

<h1 align="center">Keeb Shelf Desktop</h1>

<p align="center">
  Deine Sammlung mechanischer Tastaturen, jetzt auch unter Windows und Linux.
</p>

<p align="center">
  <a href="https://github.com/Dub76/keeb-shelf-desktop/releases/latest"><img src="https://img.shields.io/github/v/release/Dub76/keeb-shelf-desktop?label=Version&color=4c9f67" alt="Neueste Version"></a>
  <a href="https://github.com/Dub76/keeb-shelf-desktop/actions/workflows/desktop.yml"><img src="https://github.com/Dub76/keeb-shelf-desktop/actions/workflows/desktop.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/Windows%20%C2%B7%20Linux-x64-lightgrey" alt="Windows und Linux, x64">
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white" alt="Tauri 2">
  <a href="LICENSE"><img src="https://img.shields.io/badge/Lizenz-GPL--3.0--or--later-blue" alt="Lizenz GPL-3.0-or-later"></a>
</p>

<p align="center">
  <a href="#-installieren">Installieren</a> ·
  <a href="#-funktionen">Funktionen</a> ·
  <a href="#-austausch-mit-der-macos-app">macOS-Austausch</a> ·
  <a href="#%EF%B8%8F-entwickeln">Entwickeln</a> ·
  <a href="#-lizenz">Lizenz</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/galerie-dark.png">
  <img src=".github/assets/galerie-light.png" alt="Galerie mit sechs Keyboards als Karten, darüber Suche und Filter">
</picture>

## ✨ Funktionen

- ⌨️ **Fünf Bereiche:** Keyboards, Keycap-Sets, Artisans, Switches und PCBs, mit Beziehungen untereinander
- 💶 **Preise** für Keyboards, Keycap-Sets, einzelne Kits und Switches
- 📸 **Fotos:** JPEG, PNG, WebP, GIF und HEIC, per Drag-and-drop oder aus der Zwischenablage; GPS-Daten werden entfernt
- 🖼️ **Übersicht und Galerie** mit Suche, Filtern, Sortierung und Statistik
- ✏️ **Sammelbearbeitung:** mehrere Einträge gemeinsam ändern, mit Rückgängig
- 📄 **Berichte** als Excel-Datei oder über den Druckdialog als PDF, Import und Export als CSV
- 💾 **Backups:** ZIP-Backups von Hand oder täglich automatisch, auf Wunsch zusätzlich an einem zweiten Speicherort
- 📁 **Datenordner** frei wählbar, zum Beispiel in einem Cloud-Ordner für zwei Computer
- 🔄 **Updates:** die App meldet neue Versionen und prüft den Download per SHA-256
- 🌍 **Sprachen:** Deutsch und Englisch

<details>
<summary><b>Weiterer Screenshot: Liste und Editor</b></summary>
<br>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/liste-dark.png">
  <img src=".github/assets/liste-light.png" alt="Liste der Keyboards, rechts der Editor mit den Feldern des ausgewählten Eintrags">
</picture>
</details>

## 📦 Installieren

Alle Dateien liegen beim [neuesten Release](https://github.com/Dub76/keeb-shelf-desktop/releases/latest).

| System | Datei | Installation |
|---|---|---|
| 🪟 Windows | `…_x64-setup.exe` oder `…_x64_en-US.msi` | Herunterladen und ausführen |
| 🐧 Linux (alle) | `…_amd64.AppImage` | Mit `chmod +x` ausführbar machen und starten |
| 🐧 Debian, Ubuntu | `…_amd64.deb` | `sudo apt install ./<Datei>.deb` |

Die Prüfsummen stehen in `SHA256SUMS.txt`.

> [!NOTE]
> Die Installer sind nicht signiert. Windows kann deshalb beim ersten Start warnen.

> [!WARNING]
> Beim Deinstallieren unter Windows das Häkchen „Delete app data“ nicht setzen, sonst wird die Sammlung gelöscht. Das gilt auch, wenn der Setup-Assistent beim Update von Hand zuerst die alte Version entfernt.

### 📁 Wo liegen die Daten?

| System | Ordner |
|---|---|
| Windows | `%APPDATA%\de.r3d42.KeyboardManagerDesktop` |
| Linux | `~/.local/share/de.r3d42.KeyboardManagerDesktop` |

Vor jedem Import sichert die App den alten Bestand unter `Backups/before-import-<Zeit>`.

## 🔁 Austausch mit der macOS-App

Für den Mac gibt es [Keeb Shelf](https://github.com/Dub76/keeb-shelf) als eigene App. Beide Apps tauschen Sammlungen über ZIP-Backups aus (Schema 6): in der einen App exportieren, in der anderen importieren. Der Import ersetzt den vorhandenen Bestand. Die Mac-App liest Backups bis 500 MiB.

## 🛠️ Entwickeln

Voraussetzungen: Node 24+ und Rust stable. Unter Linux zusätzlich:

```bash
sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

App im Entwicklungsmodus starten:

```bash
npm ci
npm run tauri dev
```

### 🧪 Tests

```bash
node --test src/*.test.ts
cd src-tauri && cargo test
# Rundlauf mit einem echten macOS-Backup:
KM_REAL_BACKUP=/pfad/zum/backup.zip cargo test -- --ignored
```

### 🚀 Installer und Releases

[GitHub Actions](.github/workflows/desktop.yml) baut `.msi`/`.exe` (Windows) und `.AppImage`/`.deb` (Linux) als Artefakte. Lokal geht es mit `npx tauri build` auf dem jeweiligen System.

So entsteht ein Release:

1. `version` in `src-tauri/tauri.conf.json`, `package.json` und `src-tauri/Cargo.toml` anheben.
2. `npm install` und in `src-tauri` `cargo update -p keyboard-manager-desktop` ausführen.
3. Den Tag `desktop-vX.Y.Z` setzen. Er muss zur `version` in `tauri.conf.json` passen.

Der Tag veröffentlicht die Installer samt `SHA256SUMS.txt`.

<details>
<summary>Zur Geschichte des Repositorys</summary>
<br>

Bis Version 0.6.0 lag die App im Ordner `desktop/` von `Dub76/keeb-shelf`; die Historie ist übernommen. Ab 0.6.0 sucht die App hier nach Updates.

</details>

## 📜 Lizenz

GPL-3.0-or-later, siehe [LICENSE](LICENSE) und [LICENSING.md](LICENSING.md). Die App ist ein Port des Forks [Dub76/keeb-shelf](https://github.com/Dub76/keeb-shelf) von [r3d42-git/keyboard-manager-new](https://github.com/r3d42-git/keyboard-manager-new); [LICENSE-MIT](LICENSE-MIT) gilt für die früher MIT-lizenzierten Teile.
