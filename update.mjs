import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { check, click, exe, finish, installed, manifest, ps, running, seed, shot, start, stored, wait } from "./lib.mjs";
const kind = process.argv[2], file = process.argv[3];
try {
  if (kind === "msi") execFileSync("msiexec", ["/i", file, "/qn", "/norestart"]); else execFileSync(file, ["/S"]);
  check("0.7.9 installed", installed().length === 1 && installed()[0].DisplayVersion === "0.7.9", installed());
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  check("collection shown", await app.until(`document.body.textContent.includes("Testboard")`));
  check("update offered", await app.until(`document.querySelector('[data-action="install-update"]')?.textContent.includes("0.8.0")`, 60));
  shot("offered");
  await app.js(`document.querySelector('[data-action="install-update"]').click()`);
  await wait(1500); shot("question");
  check("first question", click("Jetzt laden") !== "");
  await wait(1500);
  const second = click("Installieren", 120);
  check("second question after download", second !== "");
  const name = kind === "msi" ? "Keeb.Shelf_0.8.0_x64_en-US.msi" : "Keeb.Shelf_0.8.0_x64-setup.exe";
  check("same kind of installer stored", existsSync(join(process.env.USERPROFILE, "Downloads", "Keeb Shelf Updates", name)), name);
  await wait(6000); shot("installer");
  console.log(ps("Windows-List"));
  check("app has quit", !running());
  const names = ["Uninstall", "Next >", "Next", "Install", "Finish", "Close", "I Agree", "Yes", "OK", "Weiter >", "Weiter", "Fertig stellen", "Fertigstellen"];
  const clicked = [];
  for (let i = 0; i < 12; i++) {
    if (kind === "msi") ps("Accept-License");
    const c = click(names, 12); if (!c) break;
    clicked.push(c); await wait(2500); shot("step"); console.log(`after ${c}:\n` + ps("Windows-List; Setup-Processes"));
    if (/Finish|Fertig/.test(c)) break;
  }
  check("installer finished", clicked.some((c) => /Finish|Close|Fertig/.test(c)), clicked);
  await wait(4000);
  const now = installed();
  check("exactly one entry with 0.8.0", now.length === 1 && now[0].DisplayVersion === "0.8.0", now);
  check("collection file unchanged", stored().boards[0].name === "Testboard");
  ps(`Get-Process | Where-Object Path -eq '${exe()}' | Stop-Process -Force`); await wait(2000);
  const again = await start();
  check("0.8.0 runs with the collection", await again.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version 0.8.0")`));
  shot("after"); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
