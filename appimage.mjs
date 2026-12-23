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
spawn("openbox", [], { stdio: "ignore" });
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
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
console.log(failed ? `${failed} FAILED` : "ALL PASSED"); process.exit(failed ? 1 : 0);
