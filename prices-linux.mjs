// Prices on Linux, then a restart.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { priceSteps, seedLists } from "./prices-steps.mjs";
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
  writeFileSync(join(DATA, "Current", "manifest.json"), JSON.stringify({ schemaVersion: 6, format: "keyboard-manager-zip", meta: { version: "0.7.9", createdAt: 1, updatedAt: 1, language: "de" }, lists: {},
    boards: [{ id: "b1", name: "Alpha" }], artisanSets: [], pcbs: [], photos: [], ...seedLists }));
  const open = async () => { const a = await start(); await a.until(`document.body.textContent.includes("Alpha")`); return { ...a, js: (x) => a.js(`return ${x}`) }; };
  const screen = (name) => { mkdirSync("shots", { recursive: true }); execFileSync("import", ["-window", "root", `shots/${name}.png`]); };
  let app = await open();
  await priceSteps({ app, check, stored, wait, shot: async (name) => screen(name),
    confirmDialog: async () => { execFileSync("xdotool", ["key", "Return"]); await wait(800); },
    pickFile: async (f) => { await wait(500); execFileSync("xdotool", ["type", "--delay", "40", f]); await wait(800); execFileSync("xdotool", ["key", "Return"]); await wait(1000); } });
  await app.close(); await wait(1500);
  app = await open();
  await app.js(`document.querySelector('[data-kind="switchSets"]').click()`); await wait(400);
  check("switch price shown after restart", (await app.js(`document.querySelector('#items [data-id="s1"]').textContent`)).includes("4,20"));
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
driver.kill();
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
