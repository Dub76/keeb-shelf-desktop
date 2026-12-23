// Reports on Linux: Excel through the real GTK save dialog, print to a PDF through the real print dialog.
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
  mkdirSync(join(DATA, "Current", "photos"), { recursive: true });
  writeFileSync(join(DATA, "Current", "manifest.json"), JSON.stringify({ schemaVersion: 6, format: "keyboard-manager-zip", meta: { version: "0.11.0", createdAt: 1, updatedAt: 1, language: "de" }, lists: {},
    boards: [{ id: "b1", name: "Alpha", purchasePrice: 349.99 }], keycapSets: [{ id: "k1", name: "Olivia", kits: ["Base"], purchasePrice: 120.5, photoIds: [] }], artisanSets: [], switchSets: [], pcbs: [], photos: [] }));
  const app = await start(); await app.until(`document.body.textContent.includes("Alpha")`);
  const screen = (name) => { mkdirSync("shots", { recursive: true }); execFileSync("import", ["-window", "root", `shots/${name}.png`]); };
  const keys = (...k) => execFileSync("xdotool", ["key", ...k]);
  const click = async (sel, ms) => { await app.js(`setTimeout(() => document.querySelector(${JSON.stringify(sel)}).click(), 0)`); await wait(ms); };
  const xlsx = resolve("bericht.xlsx");
  await click('[data-action="report-xlsx"]', 500); await click('#report-scope button[value="ok"]', 2500); screen("save-dialog");
  keys("ctrl+a"); execFileSync("xdotool", ["type", "--delay", "40", xlsx]); await wait(500); keys("Return"); await wait(2500); screen("saved"); keys("Return"); await wait(1000);
  check("Excel file written", existsSync(xlsx));
  if (existsSync(xlsx)) check("Excel has the entries", ["Olivia", "120,50"].every((x) => execFileSync("unzip", ["-p", xlsx, "xl/worksheets/sheet3.xml"], { encoding: "utf8" }).includes(x)));
  await click('[data-action="report-print"]', 500); await click('#report-scope button[value="ok"]', 5000); screen("print-dialog");
  const before = Date.now(); execFileSync("xdotool", ["mousemove", "405", "318", "click", "1"]); await wait(1500); screen("print-to-file"); execFileSync("xdotool", ["mousemove", "903", "718", "click", "1"]); await wait(6000); screen("after-print");
  const pdf = execFileSync("bash", ["-c", `find "$HOME" "$PWD" -name '*.pdf' -newermt @${Math.floor(before / 1000) - 1} 2>/dev/null | head -1`], { encoding: "utf8" }).trim();
  check("PDF printed", !!pdf, pdf);
  if (pdf) { const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" }); check("PDF has cover and entries", ["Alpha", "Olivia", "Bestandsbericht"].every((x) => text.includes(x)), text.slice(0, 700)); execFileSync("pdftoppm", ["-r", "50", "-png", pdf, "shots/pdf"]); }
  check("app answers after printing", (await Promise.race([app.js("return 1 + 1"), wait(10000).then(() => "timeout")])) === 2);
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
driver.kill();
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
