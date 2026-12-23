// The AppImage as a user starts it: made executable and run, first without libfuse2, then with it.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" ? "  -> " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`); if (!ok) failed++; };
const run = (cmd, ...args) => { try { return execFileSync(cmd, args, { encoding: "utf8" }).trim(); } catch (e) { return String(e.stdout ?? "").trim(); } };
const file = resolve(process.argv[2]); chmodSync(file, 0o755); mkdirSync("shots", { recursive: true });
const DATA = join(homedir(), ".local", "share", "de.r3d42.KeyboardManagerDesktop"), auto = join(DATA, "Backups", "Automatic");
const backups = () => (existsSync(auto) ? readdirSync(auto).filter((f) => f.endsWith(".zip")) : []);
const seed = (name) => { mkdirSync(join(DATA, "Current", "photos"), { recursive: true });
  writeFileSync(join(DATA, "Current", "manifest.json"), JSON.stringify({ schemaVersion: 6, format: "keyboard-manager-zip", meta: { version: "0.11.0", createdAt: 1, updatedAt: 1, language: "de" }, lists: {},
    boards: [{ id: "b1", name, purchasePrice: 349.99 }], keycapSets: [], artisanSets: [], switchSets: [], pcbs: [], photos: [] })); };
spawn("openbox", [], { stdio: "ignore" }); await wait(1000); // a window opened before the window manager is ready stays hidden
async function launch(name, env = {}) {
  const child = spawn(file, [], { env: { ...process.env, ...env }, detached: true }); let out = "", exit = null;
  child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; }); child.on("exit", (c) => { exit = c; });
  let win = "";
  for (let i = 0; i < 50 && !win && exit === null; i++) { await wait(500); win = run("xdotool", "search", "--onlyvisible", "--name", "^Keeb Shelf$").split("\n")[0]; }
  await wait(6000); run("import", "-window", "root", `shots/${name}.png`);
  console.log(`--- ${name}: window ${win || "none"}, exit ${exit}\n${out.slice(0, 1500)}`);
  return { win, exit, out, close: async () => { if (win) run("xdotool", "windowclose", win); await wait(1500); try { process.kill(-child.pid); } catch {} await wait(1000); } };
}
try {
  console.log(run("lsb_release", "-ds"), "libfuse2:", run("bash", "-c", "ldconfig -p | grep libfuse.so.2 || echo missing"));
  seed("Alpha");
  const plain = await launch("without-libfuse2");
  check("starts without libfuse2", !!plain.win, plain.out.split("\n")[0]);
  await plain.close();
  run("bash", "-c", "sudo apt-get install -y -q libfuse2 || sudo apt-get install -y -q libfuse2t64");
  const app = await launch("with-libfuse2");
  check("starts with libfuse2", !!app.win, app.out.split("\n")[0]);
  for (let i = 0; i < 20 && !backups().length; i++) await wait(500);
  check("page works: daily backup written", backups().length > 0, backups());
  check("collection kept", JSON.parse(readFileSync(join(DATA, "Current", "manifest.json"), "utf8")).boards[0].name === "Alpha");
  // Reports from the AppImage: its bundled GTK needs the dialogs and the print module. Without a remote control, by mouse.
  const mouse = async (x, y, ms) => { run("xdotool", "mousemove", String(x), String(y), "click", "1"); await wait(ms); };
  const screen = (n) => run("import", "-window", "root", `shots/${n}.png`);
  const xlsx = resolve("bericht.xlsx");
  await mouse(110, 596, 1000); screen("scope"); run("xdotool", "key", "Return"); await wait(2500); screen("save-dialog");
  run("xdotool", "key", "ctrl+a"); run("xdotool", "type", "--delay", "40", xlsx); await wait(500); run("xdotool", "key", "Return"); await wait(2500); screen("saved"); run("xdotool", "key", "Return"); await wait(1000);
  check("Excel file written", existsSync(xlsx));
  const print = async (name, x) => {
    const t0 = Math.floor(Date.now() / 1000) - 1;
    console.log(name, "cwd:", run("bash", "-c", "for p in $(pgrep -x keyboard-manage); do readlink /proc/$p/cwd; done"), "documents:", run("bash", "-c", "grep DOCUMENTS ~/.config/user-dirs.dirs || echo none"));
    await mouse(110, 633, 1000); run("xdotool", "key", "Return"); await wait(5000);
    await mouse(405, 318, 1500); screen(`${name}-selected`); await mouse(903, 718, 6000); screen(`${name}-after`);
    const pdf = run("bash", "-c", `find "$HOME" "$PWD" /tmp -name '*.pdf' -newermt @${t0} 2>/dev/null | head -1`);
    check(`PDF printed (${name})`, !!pdf, pdf + " " + x.out.slice(-300));
  };
  await print("no-documents-folder", app);
  await app.close();
  run("bash", "-c", "sudo apt-get install -y -q xdg-user-dirs && xdg-user-dirs-update");
  const normal = await launch("with-user-dirs");
  await print("documents-folder", normal);
  await normal.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
