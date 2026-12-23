// Prices of keycap sets, kits and switches in the real app; the same steps for Windows and Linux.
// app.js takes an expression. confirmDialog closes a native message, pickFile answers a native file dialog.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
export const seedLists = {
  keycapSets: [{ id: "k1", name: "Olivia", status: "Im Besitz", kits: ["Base", "Novelties"], photoIds: [] }, { id: "k2", name: "Botanical", kits: ["Base", "Base2"], photoIds: [] },
    { id: "k9", name: "Kaputt", kits: 5, kitPrices: "x", purchasePrice: { a: 1 }, photoIds: "x" }], // damaged on purpose
  switchSets: [{ id: "s1", name: "Ink", quantity: 90, installations: [], photoIds: [] }],
};
export async function priceSteps({ app, check, stored, wait, shot, confirmDialog, pickFile }) {
  const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) ?? "undefined");
  const keycaps = (id) => stored().keycapSets.find((k) => k.id === id);
  const set = async (sel, v) => { await app.js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`); await wait(100); };
  const click = async (sel, ms = 500) => { await app.js(`(setTimeout(() => document.querySelector(${JSON.stringify(sel)}).click(), 0), true)`); await wait(ms); };
  const save = () => click('[data-action="save"]', 1000);
  await click('[data-kind="keycapSets"]'); await click('#items [data-id="k9"]');
  check("damaged entry opens", await app.js(`document.querySelectorAll("#items [data-id]").length === 3 && document.querySelector("#f-name")?.value === "Kaputt"`));
  await set("#f-name", "Repariert"); await save(); await shot("damaged");
  const k9 = keycaps("k9");
  check("damaged entry saved with valid types", k9.name === "Repariert" && Array.isArray(k9.kits) && Array.isArray(k9.photoIds) && k9.purchasePrice === undefined && k9.notes.includes('{"a":1}'), JSON.stringify(k9));
  await click('[data-kind="keycapSets"]'); await click('#items [data-id="k1"]');
  await set("#f-purchasePrice", "120,50"); await set('[data-kit-price="Novelties"]', "45,5"); await save();
  same("set price saved", keycaps("k1").purchasePrice, 120.5);
  same("kit price saved", keycaps("k1").kitPrices, { Novelties: 45.5 });
  await shot("keycaps");
  const row = await app.js(`document.querySelector('#items [data-id="k1"]').textContent`);
  check("list shows both prices", row.includes("120,50") && row.includes("45,50"), row);
  check("editor fits", await app.js(`(() => { const e = document.querySelector(".editor"); return e.scrollWidth <= e.clientWidth; })()`));
  // Typing on while the save is still running must not be lost.
  await app.js(`(() => { const put = (v) => { const e = document.querySelector("#f-notes"); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }; put("eins"); document.querySelector('[data-action="save"]').click(); put("eins zwei"); return true; })()`);
  await wait(1200);
  check("text typed during a save stays and is unsaved", keycaps("k1").notes === "eins" && await app.js(`document.querySelector("#f-notes").value === "eins zwei" && !document.querySelector('[data-action="save"]').disabled`), JSON.stringify(keycaps("k1").notes));
  await save();
  check("second save has the whole text", keycaps("k1").notes === "eins zwei", JSON.stringify(keycaps("k1").notes));
  // The smallest window: scroll sideways to the prices, then select another entry.
  await app.js(`(document.querySelector("#app").style.width = "980px", document.querySelector("#items").scrollLeft = 999, true)`); await wait(200);
  const left = await app.js(`document.querySelector("#items").scrollLeft`);
  await click('#items [data-id="k2"]'); await click('#items [data-id="k1"]'); await shot("narrow");
  const narrow = await app.js(`(() => { const l = document.querySelector("#items"), r = l.getBoundingClientRect(), row = l.querySelector('[data-id="k1"]').children, name = row[0].getBoundingClientRect(), kit = row[6].getBoundingClientRect(), a = document.querySelector("#app"); return { left: l.scrollLeft, name: Math.round(name.left - r.left), kitEnd: Math.round(r.right - kit.right), over: a.scrollWidth - a.clientWidth }; })()`);
  check("narrow window: sideways position kept", left > 50 && Math.abs(narrow.left - left) <= 1, JSON.stringify([left, narrow]));
  check("narrow window: name and kit prices visible, editor fits", Math.abs(narrow.name) <= 1 && narrow.kitEnd >= -1 && narrow.over <= 0, JSON.stringify(narrow));
  await app.js(`(document.querySelector("#app").style.width = "", true)`);
  await set("#f-kits", "Base\nNovelty"); await save();
  same("renamed kit keeps its price", keycaps("k1").kitPrices, { Novelty: 45.5 });
  await set('[data-kit-price="Novelty"]', "abc"); await save(); await shot("invalid-price");
  await confirmDialog();
  same("invalid price not saved", keycaps("k1").kitPrices, { Novelty: 45.5 });
  await set('[data-kit-price="Novelty"]', "45,5"); await save();
  await click('#items [data-id="k2"]');
  await set('[data-kit-price="Base2"]', "20");
  await set("#f-kits", "Base\nBase"); await set("#f-kits", "Base\nBase3"); await shot("rename-through-other-name"); await save();
  same("rename passing another kit's name keeps the price on the kit", keycaps("k2").kitPrices, { Base3: 20 });
  await click('[data-kind="switchSets"]'); await click('#items [data-id="s1"]');
  await set("#f-pricePer10", "4,20"); await save(); await shot("switches");
  same("switch price saved", stored().switchSets[0].pricePer10, 4.2);
  // CSV with prices, one of them invalid.
  await click('[data-kind="keycapSets"]');
  const csv = resolve("preise.csv"); writeFileSync(csv, "\uFEFFName;Kits;Preis (€);Kit-Preise (€)\nLaser;Base, Accents;99,90;\"Base: 80; Accents: 19,5\"\nFalsch;Base;abc;\n");
  await click('[data-action="csv-import"]', 1500); await pickFile(csv);
  await app.until(`document.querySelector("#csv-preview").open`, 10); await shot("csv-preview");
  const heads = await app.js(`[...document.querySelectorAll("#csv-preview h3")].map(h => h.textContent).join("|")`);
  check("CSV preview rejects the invalid price", heads === "Wird angelegt (1)|Fehler (werden nicht importiert) (1)", heads);
  const importText = await app.js(`document.querySelector('#csv-preview button[value="ok"]').textContent`);
  check("one entry is singular", importText === "1 Eintrag importieren", importText);
  await click('#csv-preview button[value="ok"]', 1000);
  const laser = stored().keycapSets.find((k) => k.name === "Laser");
  same("CSV prices imported", [laser?.purchasePrice, laser?.kitPrices], [99.9, { Base: 80, Accents: 19.5 }]);
  // Backup round trip
  const before = JSON.stringify([stored().keycapSets, stored().switchSets]), zip = resolve("preise.zip");
  await app.invoke("export_zip", { dest: zip });
  await app.invoke("save", { manifest: { ...stored(), keycapSets: [], switchSets: [] } });
  await app.invoke("import_zip", { src: zip });
  const prices = (lists) => lists.flat().map((i) => [i.name, i.purchasePrice, i.kitPrices, i.pricePer10]);
  same("backup keeps the prices", prices([stored().keycapSets, stored().switchSets]), prices(JSON.parse(before)));
}
