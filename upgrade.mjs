// The published 0.11.0 with a collection, then the new Setup.exe started exactly like the app starts it.
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { check, connect, finish, installed, manifest, ps, running, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  const next = basename(process.argv[2]).match(/_(\d+\.\d+\.\d+)_/)[1];
  const old = resolve("old-setup.exe");
  writeFileSync(old, Buffer.from(await (await fetch("https://github.com/Dub76/keeb-shelf-desktop/releases/download/desktop-v0.11.0/Keeb.Shelf_0.11.0_x64-setup.exe")).arrayBuffer()));
  execFileSync(old, ["/S"]);
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  check("0.11.0 shows the collection", !!(await app.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version 0.11.0")`)));
  await app.close(); await wait(1500);
  spawn(resolve(process.argv[2]), ["/P", "/R", "/UPDATE"], { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 60 && installed()[0]?.DisplayVersion !== next; i++) await wait(500);
  const now = installed();
  check(`exactly one entry with ${next}`, now.length === 1 && now[0].DisplayVersion === next, now);
  for (let i = 0; i < 40 && !running(); i++) await wait(500);
  check("app restarted by itself", running());
  const again = await connect();
  check(`${next} runs with the collection`, !!(await again.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version ${next}")`)));
  check("collection kept", stored().boards[0].name === "Testboard");
  // An empty section on Windows
  await again.js(`document.querySelector('[data-kind="artisanSets"]').click()`); await wait(400); shot("empty-list");
  check("empty list offers an entry or a backup", await again.js(`!!document.querySelector('#items [data-action="new"]') && !!document.querySelector('#items [data-action="import"]')`));
  await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
