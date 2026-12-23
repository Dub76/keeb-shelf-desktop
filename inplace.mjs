// In-app update of the published 0.11.1 to the latest release: replaces the app in place and restarts it.
// Raise both versions after a release; the build under test is not used here.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { check, click, connect, finish, installed, manifest, ps, running, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  const old = resolve("old-setup.exe");
  writeFileSync(old, Buffer.from(await (await fetch("https://github.com/Dub76/keeb-shelf-desktop/releases/download/desktop-v0.11.1/Keeb.Shelf_0.11.1_x64-setup.exe")).arrayBuffer()));
  execFileSync(old, ["/S"]);
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  check("update offered", await app.until(`document.querySelector('[data-action="install-update"]')?.textContent.includes("0.11.2")`, 60));
  await app.js(`document.querySelector('[data-action="install-update"]').click()`);
  check("first question", click("Jetzt laden") === "Jetzt laden");
  check("second question after download", click("Installieren", 120) === "Installieren");
  await wait(1500); shot("installing");
  for (let i = 0; i < 60 && installed()[0]?.DisplayVersion !== "0.11.2"; i++) await wait(500);
  const now = installed();
  check("exactly one entry with 0.11.2", now.length === 1 && now[0].DisplayVersion === "0.11.2", now);
  for (let i = 0; i < 40 && !running(); i++) await wait(500);
  check("app restarted by itself", running());
  const again = await connect();
  check("0.11.2 runs with the collection", await again.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version 0.11.2")`));
  check("collection file unchanged", stored().boards[0].name === "Testboard");
  shot("after"); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List; Setup-Processes")); } catch {} }
finish();
