import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const DATA = join(process.env.APPDATA, "de.r3d42.KeyboardManagerDesktop");
const lib = join(import.meta.dirname, "lib.ps1");
export const ps = (code, timeout = 120000) => execFileSync("pwsh", ["-NoProfile", "-Command", `. '${lib}'; ${code}`], { encoding: "utf8", timeout }).trim();
export const click = (names, seconds = 30) => ps(`Click-Button @(${[].concat(names).map((n) => `'${n}'`).join(",")}) ${seconds}`, (seconds + 60) * 1000);
mkdirSync("shots", { recursive: true });
let n = 0;
export const shot = (name) => ps(`Shot '${join(process.cwd(), "shots", `${String(++n).padStart(2, "0")}-${name}.png`)}'`);
let failed = 0;
export function check(name, ok, detail = "") { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? "  -> " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`); if (!ok) failed++; }
export const finish = () => { console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0); };
export const installed = () => JSON.parse(ps(`ConvertTo-Json -Compress @(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName -like 'Keeb Shelf*' | Select-Object DisplayName, DisplayVersion, InstallLocation)`) || "[]");
export function exe() {
  for (const dir of [join(process.env.LOCALAPPDATA, "Keeb Shelf"), join(process.env.ProgramFiles, "Keeb Shelf")]) {
    const f = existsSync(dir) && readdirSync(dir).find((x) => /^(keyboard-manager-desktop|keeb.?shelf)\.exe$/i.test(x));
    if (f) return join(dir, f);
  }
  throw new Error("app not installed");
}
export const running = () => ps(`@(Get-Process | Where-Object Path -eq '${exe()}').Count`) !== "0";
export function seed(manifest) { mkdirSync(join(DATA, "Current", "photos"), { recursive: true }); writeFileSync(join(DATA, "Current", "manifest.json"), JSON.stringify(manifest)); }
export const manifest = (boards) => ({ schemaVersion: 6, format: "keyboard-manager-zip", meta: { version: "0.7.9", createdAt: 1, updatedAt: 1, language: "de" }, lists: {}, boards, keycapSets: [], artisanSets: [], switchSets: [], pcbs: [], photos: [] });
export const stored = () => JSON.parse(readFileSync(join(DATA, "Current", "manifest.json"), "utf8"));
// Starts the installed app and connects to its page.
export async function start() {
  launch();
  return connect();
}
export function launch() {
  const child = spawn(exe(), [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222 --remote-allow-origins=*" }, detached: true, stdio: "ignore" });
  child.unref();
}
export async function connect() {
  let page;
  for (let i = 0; i < 60 && !page; i++) { await wait(1000); page = await fetch("http://127.0.0.1:9222/json").then((r) => r.json()).then((l) => l.find((t) => t.type === "page")).catch(() => null); }
  if (!page) { console.log(ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Select-Object -First 1 -ExpandProperty CommandLine`)); shot("no-page"); throw new Error("page not reachable; windows:\n" + ps("Windows-List")); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0; const open = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); open.get(m.id)?.(m); open.delete(m.id); };
  const send = (method, params) => new Promise((r) => { open.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => { const m = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.exception?.value ?? "js error"); return m.result?.result?.value; };
  const invoke = (cmd, args = {}) => js(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  const until = async (expression, seconds = 30) => { for (let i = 0; i < seconds * 2; i++) { const v = await js(expression).catch(() => null); if (v) return v; await wait(500); } return null; };
  await until(`document.querySelector(".sidebar, .fatal")`.concat(" !== null"));
  return { js, invoke, until, send, close: async () => { ws.close(); ps(`Get-Process | Where-Object Path -eq '${exe()}' | ForEach-Object { [void]$_.CloseMainWindow() }`); for (let i = 0; i < 20 && running(); i++) await wait(500); } };
}
