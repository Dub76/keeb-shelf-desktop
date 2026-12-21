// Start beside the backup, keyboard shortcuts, appearance and About in the installed app.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, click, DATA, finish, manifest, ps, seed, shot, start, wait } from "./lib.mjs";
const auto = join(DATA, "Backups", "Automatic"), files = () => (existsSync(auto) ? readdirSync(auto) : []);
try {
  execFileSync(process.argv[2], ["/S"]);
  const m = manifest([{ id: "b1", name: "Big", photoIds: [] }]);
  m.keycapSets = [{ id: "k1", name: "Olivia", status: "owned", kits: [], photoIds: [], coverUrl: "https://example.com/a.jpg", externalImageUrls: ["https://example.com/b.jpg"] }];
  const data = Buffer.alloc(30 * 1024 * 1024, 7); data.set([0xff, 0xd8, 0xff]); mkdirSync(join(DATA, "Current", "photos"), { recursive: true });
  for (let n = 0; n < 16; n++) { const id = `x${n}`; writeFileSync(join(DATA, "Current", "photos", `${id}.jpg`), data); m.photos.push({ id, ownerType: "board", ownerId: "b1", boardId: "b1", name: id, type: "image/jpeg", file: `photos/${id}.jpg` }); m.boards[0].photoIds.push(id); }
  seed(m); mkdirSync(auto, { recursive: true }); writeFileSync(join(auto, "auto-5.zip.partial"), "x");
  const app = await start();
  check("collection shown", await app.until(`document.body.textContent.includes("Big")`), `backup files then: ${files().join(", ") || "none"}`);
  const loaded = await app.invoke("load"); const t = Date.now(); await app.invoke("save", { manifest: loaded });
  check("saving does not wait for the backup", Date.now() - t < 1500, `${Date.now() - t} ms, ${files().join(", ")}`);
  for (let i = 0; i < 120 && !files().some((f) => f.endsWith(".zip")); i++) await wait(500);
  check("backup written, cut-off one removed", files().length === 1 && files()[0].endsWith(".zip"), files());
  check("sidebar shows the new backup", await app.until(`/Auto-Backup: \\d/.test(document.querySelector(".sidebar").textContent)`));
  const press = async (n, shift = false) => { const p = { key: String(n), code: `Digit${n}`, windowsVirtualKeyCode: 48 + n, modifiers: shift ? 10 : 2 }; await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...p }); await app.send("Input.dispatchKeyEvent", { type: "keyUp", ...p }); await wait(500); };
  const active = () => app.js(`document.querySelector(".nav.active").textContent`);
  await press(7); check("Ctrl+7", (await active()) === "Statistik", await active());
  await press(4, true); check("Ctrl+Shift+4", (await active()).startsWith("Switch") && await app.js(`!!document.querySelector(".editor #f-name")`), await active());
  await press(6); check("asks before leaving the new entry", click("Verwerfen") === "Verwerfen"); await wait(500);
  await app.js(`document.querySelector('.segmented [data-kind="keycapSets"]').click()`);
  check("gallery badge", await app.until(`document.querySelector(".card-foot")?.textContent.includes("☁ 2")`)); 
  for (const [value, dark] of [["dark", true], ["light", false], ["dark", true]]) {
    await app.js(`(() => { const s = document.querySelector("#appearance"); s.value = "${value}"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await wait(1000);
    check(`appearance ${value}`, (await app.js(`matchMedia("(prefers-color-scheme: dark)").matches`)) === dark); shot(value);
  }
  await app.js(`document.querySelector('[data-action="about"]').click()`); await wait(500); shot("about");
  check("About open", await app.js(`document.querySelector("#about").open`)); await app.js(`document.querySelector('[data-about="close"]').click()`);
  await app.close();
  const again = await start(); await wait(1500);
  check("appearance kept", await again.js(`matchMedia("(prefers-color-scheme: dark)").matches && document.querySelector("#appearance").value === "dark"`)); shot("again"); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
