import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { check, click, DATA, exe, finish, manifest, ps, running, seed, shot, start, wait } from "./lib.mjs";
const cloud = join(process.env.USERPROFILE, "OneDrive Test", "Keeb Ordner"), note = join(cloud, "in-use.json"), file = join(cloud, "Current", "manifest.json");
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
try {
  execFileSync(process.argv[2], ["/S"]); mkdirSync(cloud, { recursive: true });
  const m = manifest([{ id: "b1", name: "Testboard", photoIds: ["p1"], mainPhotoId: "p1" }]);
  m.photos = [{ id: "p1", ownerType: "board", ownerId: "b1", boardId: "b1", name: "p1", type: "image/png", file: "photos/p1.png" }];
  seed(m); copyFileSync("samples/p1.png", join(DATA, "Current", "photos", "p1.png"));
  let app = await start(); await app.until(`document.body.textContent.includes("Testboard")`);
  await app.invoke("switch_data_folder", { path: cloud });
  check("collection copied", read(file).boards[0].name === "Testboard" && existsSync(join(cloud, "Current", "photos", "p1.png")));
  check("local one parked, backup written", !existsSync(join(DATA, "Current")) && readdirSync(join(DATA, "Backups")).some((d) => d.startsWith("before-folder-switch-")) && readdirSync(join(DATA, "Backups", "Automatic")).length === 1);
  check("note names this computer", read(note).name === process.env.COMPUTERNAME, read(note).name);
  await app.js("location.reload()"); await app.until(`document.querySelector('#items [data-id="b1"]') !== null`);
  await app.js(`document.querySelector('#items [data-id="b1"]').click()`);
  check("photo shown from the chosen folder", await app.until(`[...document.querySelectorAll(".photos img")].some((i) => i.naturalWidth > 0)`)); shot("cloud");
  const loaded = await app.invoke("load"); await app.invoke("save", { manifest: loaded });
  check("own saves in a row work", await app.invoke("save", { manifest: loaded }).then(() => true));
  const other = read(file); other.boards[0].name = "Vom anderen PC"; writeFileSync(file, JSON.stringify(other));
  const refused = await app.invoke("save", { manifest: loaded }).then(() => "saved", (e) => String(e.message));
  check("save refused after a change elsewhere", refused.includes("anderen Computer"), refused);
  check("change of the other computer is kept", read(file).boards[0].name === "Vom anderen PC");
  await app.close(); check("note removed on quit", !existsSync(note));

  writeFileSync(note, JSON.stringify({ deviceId: "other", name: "PC-2", since: Date.now() }));
  await start(); await wait(1500); shot("held");
  check("warning when open elsewhere, quit works", click("Beenden") !== ""); await wait(3000);
  check("app has quit", !running()); check("note of the other computer is kept", read(note).name === "PC-2");

  renameSync(cloud, cloud + " weg");
  app = await start(); check("error page instead of an empty collection", await app.until(`document.querySelector(".fatal")?.textContent.includes("nicht erreichbar")`)); shot("missing");
  check("folder not created again", !existsSync(cloud));
  await app.js(`document.querySelector('.fatal [data-action="backups"]').click()`); await app.until(`document.querySelector('[data-backup="folder-local"]') !== null`);
  await app.js(`document.querySelector('[data-backup="folder-local"]').click()`);
  check("switch confirmed", click("Wechseln") !== "");
  check("goes on locally with the backup", await app.until(`!document.querySelector(".fatal") && document.body.textContent.includes("Testboard")`)); shot("local"); await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
