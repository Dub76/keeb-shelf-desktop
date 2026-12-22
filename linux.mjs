// Linux (deb, WebKitGTK) through tauri-driver: start, editing, switches, daily backup, restore, restart.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? "  -> " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`); if (!ok) failed++; };
const bin = process.argv[2];
const DATA = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "de.r3d42.KeyboardManagerDesktop");
const stored = () => JSON.parse(readFileSync(join(DATA, "Current", "manifest.json"), "utf8"));
const auto = join(DATA, "Backups", "Automatic"), autos = () => (existsSync(auto) ? readdirSync(auto) : []);
const W = "http://127.0.0.1:4444";
const wd = async (method, path, body) => { const r = await fetch(W + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${path}: ${j.value.error} ${j.value.message}`); return j.value; };
async function start() {
  const s = await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: bin } } } });
  const id = s.sessionId;
  const js = (code) => wd("POST", `/session/${id}/execute/async`, { script: `const done = arguments[arguments.length - 1]; Promise.resolve().then(async () => { ${code} }).then((v) => done({ v }), (e) => done({ e: String(e) }));`, args: [] }).then((r) => { if (r.e) throw new Error(r.e); return r.v; });
  const until = async (expr, s = 30) => { for (let i = 0; i < s * 2; i++) { const v = await js(`return ${expr}`).catch(() => null); if (v) return v; await wait(500); } return null; };
  const shot = async (name) => { mkdirSync("shots", { recursive: true }); writeFileSync(join("shots", `${name}.png`), Buffer.from(await wd("GET", `/session/${id}/screenshot`), "base64")); };
  return { id, js, until, shot, invoke: (c, a = {}) => js(`return window.__TAURI_INTERNALS__.invoke(${JSON.stringify(c)}, ${JSON.stringify(a)})`), title: () => wd("GET", `/session/${id}/title`), close: () => wd("DELETE", `/session/${id}`) };
}
spawn("openbox", [], { stdio: "ignore" }); // dialogs get the keyboard focus only with a window manager
const driver = spawn("tauri-driver", [], { stdio: "inherit" });
try {
  for (let i = 0; i < 40; i++) { if (await fetch(W + "/status").then(() => true, () => false)) break; await wait(250); }
  const fresh = await start();
  check("first start offers an entry or a backup", !!(await fresh.until(`document.querySelector('#items [data-action="new"]') && document.querySelector('#items [data-action="import"]')`)));
  await fresh.shot("first-start");
  await fresh.close(); await wait(1500);
  mkdirSync(join(DATA, "Current", "photos"), { recursive: true });
  writeFileSync(join(DATA, "Current", "manifest.json"), JSON.stringify({ schemaVersion: 6, format: "keyboard-manager-zip", meta: { version: "0.7.9", createdAt: 1, updatedAt: 1, language: "de" }, lists: {},
    boards: [{ id: "b1", name: "Alpha" }, { id: "b2", name: "Beta" }], keycapSets: [], artisanSets: [], switchSets: [{ id: "s1", name: "Ink", quantity: 90, installations: [], photoIds: [] }], pcbs: [], photos: [] }));
  let app = await start();
  check("collection shown", !!(await app.until(`document.body.textContent.includes("Beta")`)));
  check("window title", (await app.title()) === "Keeb Shelf", await app.title());
  const set = (sel, v, ev = "input") => app.js(`const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("${ev}", { bubbles: true }));`);
  await app.js(`document.querySelector('#items [data-id="b1"]').click()`); await wait(500);
  check("editor sections", (await app.js(`return [...document.querySelectorAll(".fields h3.group")].map(h => h.textContent).join("|")`)) === "Basisdaten|Keyboard|Kauf|Komponenten|Notizen");
  await set("#f-color", "Rot"); await set("#bsw-add", "s1", "change"); await wait(300); await set('[data-bsw="0"]', "70"); await wait(200);
  await app.js(`document.querySelector('[data-action="save"]').click()`); await wait(1000);
  check("saved", stored().boards.find((b) => b.id === "b1").color === "Rot");
  await app.shot("editor");
  check("editor buttons fit", (await app.js(`const e = document.querySelector(".editor"), s = document.querySelector('[data-action="save"]').getBoundingClientRect(); return e.scrollWidth <= e.clientWidth && s.right <= e.getBoundingClientRect().right`)) === true);
  const big = resolve("big.jpg"); execFileSync("convert", ["-size", "4000x3000", "plasma:", big]);
  const t0 = Date.now(); const rec = await app.invoke("add_photo", { path: big, ownerType: "board", ownerId: "b1" });
  const size = execFileSync("identify", ["-format", "%w %h", join(DATA, "Current", rec.file)], { encoding: "utf8" });
  const [w, h] = size.split(" ").map(Number);
  check("large photo scaled", w <= 1920 && h <= 1080 && rec.type === "image/jpeg", `${size} ${rec.type} in ${Date.now() - t0} ms`);
  check("switches saved", JSON.stringify(stored().switchSets[0].installations) === JSON.stringify([{ boardId: "b1", quantity: 70 }]));
  for (let i = 0; i < 30 && !autos().some((f) => f.endsWith(".zip")); i++) await wait(500);
  check("daily backup written", autos().some((f) => f.endsWith(".zip")), autos());
  await app.js(`document.querySelector('[data-kind="switchSets"]').click()`); await wait(300);
  check("Ctrl+7 opens statistics", (await app.js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "7", code: "Digit7", ctrlKey: true, bubbles: true })); await new Promise(r => setTimeout(r, 300)); return !!document.querySelector("main.stats")`)) === true);
  const zip = resolve("linux.zip");
  check("backup exported", (await app.invoke("export_zip", { dest: zip })) === true && existsSync(zip));
  const info = await app.invoke("inspect_backup", { src: zip });
  check("backup inspected", info.boards === 2 && info.switchSets === 1, info);
  await app.invoke("save", { manifest: { ...stored(), boards: [] } });
  const previous = await app.invoke("import_zip", { src: zip });
  check("restored, previous kept", stored().boards.length === 2 && !!previous && existsSync(join(previous, "manifest.json")), previous);
  // The real GTK open dialog: "/" opens its path field.
  const input = resolve("neu.csv"); writeFileSync(input, "\uFEFFName;Format\nGamma;TKL\nAlpha;TKL\n;60%\n");
  await app.js(`document.querySelector('[data-kind="boards"]').click(); await new Promise(r => setTimeout(r, 300)); document.querySelector('[data-action="csv-import"]').click();`); await wait(2000);
  execFileSync("xdotool", ["type", "--delay", "40", input]); await wait(800);
  mkdirSync("shots", { recursive: true }); execFileSync("import", ["-window", "root", "shots/gtk-dialog.png"]);
  execFileSync("xdotool", ["key", "Return"]);
  await app.until(`document.querySelector("#csv-preview").open`, 10);
  check("CSV preview", (await app.js(`return [...document.querySelectorAll("#csv-preview h3")].map(h => h.textContent).join("|")`)) === "Wird angelegt (1)|Fehler (werden nicht importiert) (1)|Übersprungen (1)");
  await app.shot("csv-preview");
  await app.js(`document.querySelector('#csv-preview button[value="ok"]').click()`); await wait(1000);
  check("CSV imported", stored().boards.map((b) => b.name).sort().join("|") === "Alpha|Beta|Gamma");
  await app.js(`localStorage.setItem("appearance", "dark")`);
  await app.close(); await wait(1500);
  app = await start();
  check("restart shows the data", !!(await app.until(`document.body.textContent.includes("Alpha")`)));
  await app.shot("restart");
  // Update like a user on Linux: the app downloads and checks the .deb, the user installs it.
  await app.js(`document.querySelector('[data-action="check-updates"]')?.click()`);
  await app.until(`/Version \\d+\\.\\d+\\.\\d+ ist verfügbar/.test(document.body.textContent)`, 20);
  const version = await app.js(`return document.body.textContent.match(/Version (\\d+\\.\\d+\\.\\d+) ist verfügbar/)?.[1] ?? null`);
  check("update offered", !!version, version);
  const dl = version ? await app.invoke("download_update", { version }).catch((e) => ({ error: String(e) })) : {};
  check("update downloaded and checked", dl.action === "folder" && /\.deb$/.test(dl.path ?? "") && existsSync(dl.path), dl);
  check("appearance kept", (await app.js(`return document.querySelector("#appearance").value`)) === "dark");
  await app.close(); await wait(1500);
  if (dl?.path && existsSync(dl.path)) {
    execFileSync("sudo", ["apt-get", "install", "-y", "-q", dl.path], { stdio: "inherit" });
    app = await start();
    check("updated app shows the data", !!(await app.until(`document.body.textContent.includes("Alpha") && document.body.textContent.includes("Gamma")`)));
    check("updated app reports the new version", !!(await app.until(`document.body.textContent.includes("Version ${version}")`)), version);
    await app.shot("updated");
    await app.close();
  }
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
driver.kill();
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
