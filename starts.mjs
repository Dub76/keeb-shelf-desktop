// Time from start to a visible window, several starts, each with fresh or kept app data.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, ...args) => { try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch (e) { return String(e.stdout ?? "").trim(); } };
const file = resolve(process.argv[2]); chmodSync(file, 0o755); mkdirSync("shots", { recursive: true });
const fresh = (n) => { for (const d of [".local/share", ".cache", ".config"]) { const p = join(homedir(), d, "de.r3d42.KeyboardManagerDesktop"); if (existsSync(p)) renameSync(p, `${p}.old${n}`); } };
spawn("openbox", [], { stdio: "ignore" }); await wait(1000);
let slow = 0;
console.log("bus:", process.env.DBUS_SESSION_BUS_ADDRESS ?? "none");
for (const [n, kind] of ["fresh", "kept", "fresh", "kept"].entries()) {
  if (kind === "fresh") fresh(n);
  const t0 = Date.now(), child = spawn(file, [], { detached: true }); let out = "", exit = null;
  child.stderr.on("data", (d) => { out += d; }); child.on("exit", (c) => { exit = c; });
  let win = ""; while (!win && exit === null && Date.now() - t0 < 80000) { await wait(200); win = run("xdotool", "search", "--onlyvisible", "--name", "^Keeb Shelf$").split("\n")[0]; }
  const s = (Date.now() - t0) / 1000;
  if (!win) console.log(run("bash", "-c", `ps -ef | grep -iE "keyboard|webkit" | grep -v grep; for p in $(pgrep -f keyboard-manager-desktop); do echo "$p $(cat /proc/$p/wchan) $(ls -l /proc/$p/fd | grep -c socket)"; done`));
  await wait(3000); run("import", "-window", "root", `shots/start-${n + 1}.png`);
  console.log(`${win && s < 15 ? "PASS" : "FAIL"}  start ${n + 1} (${kind})  -> ${win ? s.toFixed(1) + " s" : "no window"}, exit ${exit} ${out.trim().split("\n").slice(0, 4).join(" | ").slice(0, 500)}`);
  if (!win || s >= 15) slow++;
  try { process.kill(-child.pid); } catch {} await wait(2000);
}
console.log(slow ? `${slow} FAILED` : "ALL PASSED"); process.exit(slow ? 1 : 0);
