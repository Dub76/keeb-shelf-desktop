// Update of a Setup.exe installation: replaces the app in place without questions and restarts it.
import { execFileSync } from "node:child_process";
import { check, click, connect, finish, installed, manifest, ps, running, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  check("update offered", await app.until(`document.querySelector('[data-action="install-update"]')?.textContent.includes("0.8.0")`, 60));
  await app.js(`document.querySelector('[data-action="install-update"]').click()`);
  check("first question", click("Jetzt laden") === "Jetzt laden");
  check("second question after download", click("Installieren", 120) === "Installieren");
  await wait(1500); shot("installing");
  for (let i = 0; i < 60 && installed()[0]?.DisplayVersion !== "0.8.0"; i++) await wait(500);
  const now = installed();
  check("exactly one entry with 0.8.0", now.length === 1 && now[0].DisplayVersion === "0.8.0", now);
  for (let i = 0; i < 40 && !running(); i++) await wait(500);
  check("app restarted by itself", running());
  const again = await connect();
  check("0.8.0 runs with the collection", await again.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version 0.8.0")`));
  check("collection file unchanged", stored().boards[0].name === "Testboard");
  shot("after"); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List; Setup-Processes")); } catch {} }
finish();
