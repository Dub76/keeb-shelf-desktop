// Editor: switches assigned in the keyboard editor, CSV export of the listed entries, suggestions, sections.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { check, finish, manifest, ps, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  const m = manifest([{ id: "b1", name: "Alpha" }, { id: "b2", name: "Beta" }]);
  m.switchSets = [{ id: "s1", name: "Ink", quantity: 90, installations: [], photoIds: [] }];
  seed(m);
  const app = await start(); await app.until(`document.body.textContent.includes("Beta")`);
  const set = (sel, v, ev = "input") => app.js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("${ev}", { bubbles: true })); })()`);
  await app.js(`document.querySelector('#items [data-id="b1"]').click()`); await wait(400);
  check("sections", (await app.js(`[...document.querySelectorAll(".fields h3.group")].map(h => h.textContent).join("|")`)) === "Basisdaten|Keyboard|Kauf|Komponenten|Notizen");
  check("suggestions", (await app.js(`[...document.querySelectorAll("#dl-mounting option")].map(o => o.value).join("|")`)).includes("Gasket"));
  await set("#bsw-add", "s1", "change"); await wait(300);
  await set('[data-bsw="0"]', "65"); await wait(200); shot("switches");
  await app.js(`document.querySelector('[data-action="save"]').click()`); await wait(1000);
  check("switches saved on the switch set", JSON.stringify(stored().switchSets[0].installations) === JSON.stringify([{ boardId: "b1", quantity: 65 }]), JSON.stringify(stored().switchSets[0].installations));
  await set("#search", "Beta"); await wait(400);
  const csv = resolve("liste.csv");
  await app.js(`setTimeout(() => document.querySelector('[data-action="csv-export"]').click(), 0)`);
  check("save dialog", ps(`Save-As '${csv}'`) === "saved"); await wait(1500);
  const text = existsSync(csv) ? readFileSync(csv, "utf8") : "";
  check("CSV holds only the listed entry", text.includes("Beta") && !text.includes("Alpha"), text.slice(0, 200));
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
