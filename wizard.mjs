// Update by hand: runs the 0.8.0 setup wizard over 0.7.9 and logs what "Next" does on the page "Already Installed".
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { check, click, exe, finish, installed, ps, shot, wait } from "./lib.mjs";
const names = (list) => ps(`@(Windows-List; Setup-Processes) -notmatch 'Progman|Shell_Tray|CASCADIA'`).split(/\r?\n/).map((l) => `after ${list}: ${l}`).join("\n");
try {
  execFileSync(process.argv[2], ["/S"]);
  const dir = join(exe(), ".."); 
  console.log("[proc] keys " + ps(`Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Keeb Shelf' | Select-Object UninstallString, InstallLocation, DisplayVersion | ConvertTo-Json -Compress`));
  execFileSync("gh", ["release", "download", "desktop-v0.8.0", "--repo", process.env.GITHUB_REPOSITORY, "--pattern", "*setup.exe"]);
  spawn(join(process.cwd(), "Keeb.Shelf_0.8.0_x64-setup.exe"), [], { detached: true, stdio: "ignore" }).unref();
  click("Next >"); await wait(1000); click("I Agree"); await wait(1500);
  check("mouse click on Next", ps("Mouse-Click 'Next >'") !== "");
  for (let i = 0; i < 4; i++) { console.log(names(`Next ${i}`)); await wait(500); }
  shot("after-next");
  const steps = [];
  for (let i = 0; i < 8; i++) { const c = click(["Uninstall", "Install", "Close", "Next >", "Finish"], 10); if (!c) break; steps.push(c); await wait(2500); shot("step"); if (c === "Finish") break; }
  check("wizard finishes with 0.8.0", installed()[0]?.DisplayVersion === "0.8.0", { steps, now: installed() });
  if (installed()[0]?.DisplayVersion !== "0.8.0") {
    ps("Get-Process | Where-Object Name -like 'Keeb.Shelf*' | Stop-Process -Force");
    const p = spawn(join(dir, "uninstall.exe"), [`_?=${dir}`], { windowsVerbatimArguments: true });
    p.on("exit", (c) => console.log(`[proc] uninstaller exit code ${c}`));
    await wait(3000); console.log(names("uninstaller alone")); shot("uninstaller"); p.kill();
  }
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); } catch {} }
await wait(500); finish();
