// English surface with prices: labels, CSV export read back in, print.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { check, finish, manifest, ps, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  seed({ ...manifest([{ id: "b1", name: "Alpha", purchasePrice: 349.99 }]),
    keycapSets: [{ id: "k1", name: "Olivia", kits: ["Base", "Novelties"], purchasePrice: 1234.5, kitPrices: { Novelties: 45.5 }, photoIds: [] }],
    switchSets: [{ id: "s1", name: "Ink", quantity: 90, pricePer10: 4.2, installations: [], photoIds: [] }] });
  const app = await start(); await app.until(`document.body.textContent.includes("Alpha")`);
  await app.js(`(() => { const e = document.querySelector("#language"); e.value = "en"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`); await wait(1000);
  const click = async (sel, ms = 500) => { await app.js(`(setTimeout(() => document.querySelector(${JSON.stringify(sel)}).click(), 0), true)`); await wait(ms); };
  const text = () => app.js(`document.body.innerText`);
  const german = /Preis|Hersteller|Speichern|Löschen|Notizen|Sortierung|Stück|Einträge|Darstellung|Sprache/;
  for (const [kind, id] of [["boards", "b1"], ["keycapSets", "k1"], ["switchSets", "s1"]]) {
    await click(`[data-kind="${kind}"]`); await click(`#items [data-id="${id}"]`); await shot(`en-${kind}`);
    const t = await text(), found = t.match(german); check(`${kind}: no German labels`, !found, found?.[0] ?? "");
  }
  await click('[data-kind="keycapSets"]'); await click('#items [data-id="k1"]');
  const price = await app.js(`document.querySelector("#f-purchasePrice").value`);
  check("price shown with a point", price === "1234.5", price);
  await app.js(`(() => { const e = document.querySelector("#f-purchasePrice"); e.value = "1234.75"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`); await click('[data-action="save"]', 1000);
  check("English price saved", stored().keycapSets[0].purchasePrice === 1234.75 && stored().keycapSets[0].kitPrices.Novelties === 45.5, JSON.stringify(stored().keycapSets[0]));
  const csv = resolve("keycaps.csv"); await click('[data-action="csv-export"]');
  check("save dialog", ps(`Save-As '${csv}'`) === "saved"); await wait(1500);
  const out = existsSync(csv) ? readFileSync(csv, "utf8") : ""; check("CSV has both prices", out.includes("1234,75") && out.includes("Novelties: 45,5"), out.slice(0, 400));
  await app.invoke("save", { manifest: { ...stored(), keycapSets: [] } }); await app.close(); await wait(1500);
  const again = await start(); await again.until(`document.body.textContent.includes("Alpha")`);
  await again.js(`document.querySelector('[data-kind="keycapSets"]').click()`); await wait(500);
  await again.js(`(setTimeout(() => document.querySelector('[data-action="csv-import"]').click(), 0), true)`);
  check("open dialog", ps(`Save-As '${csv}'`) === "saved"); await wait(1500); shot("en-csv-preview");
  await again.js(`document.querySelector('#csv-preview button[value="ok"]').click()`); await wait(1000);
  const back = stored().keycapSets[0]; check("CSV read back with prices", back?.purchasePrice === 1234.75 && back?.kitPrices?.Novelties === 45.5, JSON.stringify(back));
  const within = (p, s = 10) => Promise.race([p, wait(s * 1000).then(() => "timeout")]);
  await again.js(`document.querySelector('[data-action="report-print"]').click()`); await wait(300);
  await again.js(`(setTimeout(() => document.querySelector('#report-scope button[value="ok"]').click(), 0), true)`); await wait(4000); shot("en-print");
  ps("[System.Windows.Forms.SendKeys]::SendWait('{ESC}')"); await wait(2000);
  const printed = await within(again.js(`document.querySelector("#print").innerText || document.querySelector("#print").textContent`));
  check("print is English and has the board", printed.includes("Alpha") && !german.test(printed), printed.match(german)?.[0] ?? "");
  await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
