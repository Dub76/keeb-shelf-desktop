import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, DATA, finish, manifest, ps, seed, shot, start, stored } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  // A 12 megapixel JPEG as a phone writes it: stored sideways, left half red, with orientation 6.
  const big = resolve("big.jpg");
  ps(`$b=New-Object System.Drawing.Bitmap 4032,3024; $g=[System.Drawing.Graphics]::FromImage($b); $g.Clear('Blue'); $g.FillRectangle([System.Drawing.Brushes]::Red,0,0,2016,3024); $p=[System.Runtime.CompilerServices.RuntimeHelpers]::GetUninitializedObject([System.Drawing.Imaging.PropertyItem]); $p.Id=0x112; $p.Type=3; $p.Len=2; $p.Value=[byte[]](6,0); $b.SetPropertyItem($p); $b.Save('${big}',[System.Drawing.Imaging.ImageFormat]::Jpeg)`);
  seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start();
  await app.until(`document.body.textContent.includes("Testboard")`);
  const m = await app.invoke("load"); m.boards[0].photoIds = [];
  for (const [label, path] of [["large JPEG", big], ["HEIC", resolve("samples/rotated-gps.heic")]]) {
    const t = Date.now(); const rec = await app.invoke("add_photo", { path, ownerType: "board", ownerId: "b1" });
    check(`${label} imported as JPEG`, rec.type === "image/jpeg", `${Date.now() - t} ms, ${statSync(join(DATA, "Current", rec.file)).size} bytes`);
    m.photos.push(rec); m.boards[0].photoIds.push(rec.id);
  }
  const web = await app.invoke("add_photo_url", { url: "https://raw.githubusercontent.com/Dub76/keeb-shelf-desktop/main/src-tauri/icons/128x128.png", name: "icon.png", ownerType: "board", ownerId: "b1" });
  check("image downloaded over HTTPS", web.type === "image/png"); m.photos.push(web); m.boards[0].photoIds.push(web.id);
  m.boards[0].mainPhotoId = m.boards[0].photoIds[0];
  await app.invoke("save", { manifest: m });
  await app.js("location.reload()"); await app.until(`document.querySelector('#items [data-id="b1"]') !== null`);
  await app.js(`document.querySelector('#items [data-id="b1"]').click()`);
  await app.until(`document.querySelector('[data-action="details"]') !== null`); await app.js(`document.querySelector('[data-action="details"]').click()`);
  const size = await app.until(`(() => { const i = [...document.querySelectorAll("#details img")].find((x) => x.naturalWidth && x.naturalHeight === 1080); return i && [i.naturalWidth, i.naturalHeight]; })()`);
  check("photo shown upright at 810 x 1080", size?.[0] === 810, size); shot("details");
  const zip = resolve("backup.zip");
  check("backup readable by the Mac app", (await app.invoke("export_zip", { dest: zip })) === true);
  await app.invoke("save", { manifest: { ...m, boards: [], photos: [] } });
  await app.invoke("import_zip", { src: zip });
  check("backup restored", stored().boards[0].photoIds.length === 3 && stored().photos.every((p) => existsSync(join(DATA, "Current", p.file))));
  await app.close();

  const data = Buffer.alloc(30 * 1024 * 1024, 7); data.set([0xff, 0xd8, 0xff]);
  const large = manifest([{ id: "b1", name: "Big", photoIds: [] }]); mkdirSync(join(DATA, "Current", "photos"), { recursive: true });
  for (let n = 0; n < 18; n++) { const id = `x${n}`; writeFileSync(join(DATA, "Current", "photos", `${id}.jpg`), data); large.photos.push({ id, ownerType: "board", ownerId: "b1", boardId: "b1", name: id, type: "image/jpeg", file: `photos/${id}.jpg` }); large.boards[0].photoIds.push(id); }
  seed(large); rmSync(join(DATA, "Backups"), { recursive: true, force: true });
  const again = await start(); await again.until(`document.body.textContent.includes("Big")`);
  check("540 MB backup is marked as too large for the Mac app", (await again.invoke("export_zip", { dest: zip })) === false, `${statSync(zip).size} bytes`);
  await again.invoke("import_zip", { src: zip });
  check("540 MB backup restored", stored().photos.length === 18); await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
