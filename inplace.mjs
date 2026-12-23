// In-app update of the published 0.11.2 to the latest release: replaces the app in place and restarts it.
// Raise both versions after a release; the build under test is not used here.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { check, click, connect, finish, installed, manifest, ps, running, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  const old = resolve("old-setup.exe");
  writeFileSync(old, Buffer.from(await (await fetch("https://github.com/Dub76/keeb-shelf-desktop/releases/download/desktop-v0.11.2/Keeb.Shelf_0.11.2_x64-setup.exe")).arrayBuffer()));
  execFileSync(old, ["/S"]);
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  const offered = `document.querySelector('[data-action="install-update"]')?.textContent.includes("0.11.3")`;
  if (!(await app.until(offered, 15))) {
    // Test machines share their addresses, so GitHub's limit for anonymous requests is often used up.
    const url = "https://api.github.com/repos/Dub76/keeb-shelf-desktop/releases?per_page=30";
    const answer = await app.js(`fetch(${JSON.stringify(url)}).then(async (r) => r.status + " remaining " + r.headers.get("x-ratelimit-remaining") + " " + (r.ok ? "" : (await r.text()).slice(0, 90)), String)`);
    console.log("no offer at start; the page gets:", answer);
    check("only the request limit prevents the offer", /^(403|429) /.test(answer), answer);
    // Same list, read with the token of the workflow; everything after it is the real way.
    const list = (await (await fetch(url, { headers: { authorization: `Bearer ${process.env.GH_TOKEN}` } })).json()).map(({ tag_name, html_url, draft, prerelease }) => ({ tag_name, html_url, draft, prerelease }));
    await app.js(`(() => { const real = window.fetch; window.fetch = (u, o) => String(u).startsWith("https://api.github.com/") ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify(list))})) : real(u, o); document.querySelector('[data-action="check-updates"]').click(); return true; })()`);
  }
  check("update offered", await app.until(offered, 30));
  await app.js(`document.querySelector('[data-action="install-update"]').click()`);
  check("first question", click("Jetzt laden") === "Jetzt laden");
  check("second question after download", click("Installieren", 120) === "Installieren");
  await wait(1500); shot("installing");
  for (let i = 0; i < 60 && installed()[0]?.DisplayVersion !== "0.11.3"; i++) await wait(500);
  const now = installed();
  check("exactly one entry with 0.11.3", now.length === 1 && now[0].DisplayVersion === "0.11.3", now);
  for (let i = 0; i < 40 && !running(); i++) await wait(500);
  check("app restarted by itself", running());
  const again = await connect();
  check("0.11.3 runs with the collection", await again.until(`document.body.textContent.includes("Testboard") && document.body.textContent.includes("Version 0.11.3")`));
  check("collection file unchanged", stored().boards[0].name === "Testboard");
  shot("after"); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List; Setup-Processes")); } catch {} }
finish();
