import test from "node:test";
import assert from "node:assert/strict";
import { buildReport, columnName, excelSerial, printHtml, reportFileName, statusLabel, xlsxEntries, xmlEscape } from "./report.ts";

const manifest = () => ({
  boards: [
    { id: "b2", name: "Zeta", status: "sold", purchasePrice: 100, keycaps: "Legacy-Caps", updatedAt: Date.UTC(2026, 0, 1) },
    { id: "b1", name: "neo65", manufacturer: "Qwertykeys", purchasePrice: 349.99, keycapSetId: "k1", mainPhotoId: "p1", photoIds: ["p1"], remark: "a < b & \u0001c" },
  ],
  keycapSets: [{ id: "k1", name: "GMK Olivia", legendMethod: "Double Shot", status: "owned", kits: ["Base", "Novelties"], purchasePrice: 120, kitPrices: { Novelties: 45 }, purchaseDate: 1, mountedBoardId: "b1", sourceUrl: "https://example.com/olivia" }],
  artisanSets: [],
  switchSets: [{ id: "s1", name: "Oil King", pins: "5", quantity: 90, pricePer10: 6.5, installations: [{ boardId: "b1", quantity: 70 }] }],
  pcbs: [],
  photos: [{ id: "p1", file: "photos/p1.jpg" }],
});

test("sections mirror the macOS columns and resolve relations", () => {
  const r = buildReport(manifest(), undefined, 0, "0.1.0");
  assert.deepEqual(r.sections.map((s) => s.title), ["Keyboards", "Keycap-Sets", "Artisans", "Switches", "PCBs"]);
  for (const s of r.sections) for (const row of s.rows) assert.equal(row.values.length, s.columns.length);
  const boards = r.sections[0];
  assert.equal(boards.columns.length, 24);
  assert.deepEqual(boards.rows.map((x) => x.id), ["b1", "b2"], "sorted by name, case-insensitive");
  const b1 = boards.rows[0].values;
  assert.equal(b1[5], "Vorhanden");
  assert.equal(b1[6], "349,99 €");
  assert.equal(b1[17], "Oil King");
  assert.equal(b1[18], "GMK Olivia");
  assert.equal(boards.rows[1].values[18], "Legacy-Caps");
  const keycap = r.sections[1].rows[0].values;
  assert.deepEqual(keycap.slice(4, 11), ["Double Shot", "Vorhanden", "120,00 €", "Base, Novelties", "Novelties 45,00 €", { date: 1 }, "neo65"]);
  const sw = r.sections[3].rows[0].values;
  assert.deepEqual([sw[11], sw[14], sw[15], sw[16], sw[17], sw[18]], ["5 PIN", 90, 70, 20, "6,50 €", "neo65"]);
});

test("helpers", () => {
  assert.equal(statusLabel("wishlist"), "Wunschliste");
  assert.equal(statusLabel("Im Group Buy"), "Im Group Buy");
  assert.deepEqual([1, 26, 27, 52, 703].map(columnName), ["A", "Z", "AA", "AZ", "AAA"]);
  assert.equal(xmlEscape("a<b>&\"'\u0001"), "a&lt;b&gt;&amp;&quot;&apos;");
  assert.equal(Math.round(excelSerial(new Date(2026, 0, 1, 12).getTime()) * 2) / 2, 46023.5);
  assert.equal(reportFileName("xlsx", new Date(2026, 11, 4)), "keeb-shelf-bestand-2026-12-04.xlsx");
});

test("xlsx package has every part, escapes text and links https sources", () => {
  const entries = new Map(xlsxEntries(buildReport(manifest(), undefined, 0, "0.1.0")));
  for (let i = 1; i <= 6; i++) assert.ok(entries.has(`xl/worksheets/sheet${i}.xml`));
  assert.ok(entries.get("xl/workbook.xml")!.includes('name="Übersicht"'));
  assert.ok(entries.get("[Content_Types].xml")!.includes("/xl/worksheets/sheet6.xml"));
  const boards = entries.get("xl/worksheets/sheet2.xml")!;
  assert.ok(boards.includes("a &lt; b &amp; c"));
  assert.ok(!boards.includes("\u0001"));
  assert.ok(entries.get("xl/worksheets/_rels/sheet3.xml.rels")!.includes('Target="https://example.com/olivia"'));
  assert.ok(entries.get("xl/worksheets/sheet3.xml")!.includes('<hyperlink ref="M5" r:id="rId1"/>'));
  for (const [path, xml] of entries) assert.ok(xml.startsWith("<?xml"), path);
});

test("print html shows pdf columns and photos", () => {
  const html = printHtml(buildReport(manifest(), ["boards"], 0, "0.1.0"), (id) => (id === "p1" ? "asset://p1.jpg" : undefined));
  assert.ok(html.includes("2 Einträge"));
  assert.ok(html.includes('<img src="asset://p1.jpg"'));
  assert.equal((html.match(/<th/g) ?? []).length, 1 + 6, "photo + six pdf columns");
});

test("a report with some sections names them and holds only their sheets", () => {
  const r = buildReport(manifest(), ["boards", "switchSets"], 0, "0.1.0");
  const entries = new Map(xlsxEntries(r));
  assert.ok(entries.has("xl/worksheets/sheet3.xml") && !entries.has("xl/worksheets/sheet4.xml"));
  assert.ok(entries.get("xl/worksheets/sheet1.xml")!.includes("Keyboards, Switches"));
  assert.ok(printHtml(r, () => undefined).includes("<dd>Keyboards, Switches</dd>"));
  assert.ok(printHtml(buildReport(manifest()), () => undefined).includes("<dd>Alle Bereiche</dd>"));
});

test("keycap sets from older backups without kits do not stop the report", () => {
  assert.equal(buildReport({ ...manifest(), keycapSets: [{ id: "k1", name: "GMK" }] }, ["keycapSets"]).sections[0].rows.length, 1);
});

test("current filters limit the report and are named in it", () => {
  const pick = (kind: string, list: Record<string, any>[]) =>
    kind === "boards" ? { rows: list.filter((b) => b.status === "sold"), filter: "Status: Verkauft" } : { rows: list, filter: "" };
  const r = buildReport(manifest(), ["boards", "switchSets"], 0, "0.1.0", pick);
  assert.deepEqual(r.sections[0].rows.map((x) => x.id), ["b2"]);
  assert.equal(r.sections[1].rows.length, 1);
  const html = printHtml(r, () => undefined);
  assert.ok(html.includes("<dt>Filter</dt><dd>Angewendet</dd>"));
  assert.ok(html.includes("1 Eintrag · Filter: Status: Verkauft"));
  const summary = new Map(xlsxEntries(r)).get("xl/worksheets/sheet1.xml")!;
  assert.ok(summary.includes("Angewendet") && summary.includes("Status: Verkauft") && summary.includes("Keine"));
  const all = buildReport(manifest(), ["boards"], 0, "0.1.0");
  assert.equal(all.sections[0].rows.length, 2);
  assert.ok(printHtml(all, () => undefined).includes("<dd>Nicht angewendet</dd>"));
  assert.ok(!new Map(xlsxEntries(all)).get("xl/worksheets/sheet1.xml")!.includes('r="C8"'), "no filter column without filters");
});

test("a report without preview images has no photo column", () => {
  const r = buildReport(manifest(), ["boards"], 0, "0.1.0");
  const html = printHtml(r, null);
  assert.ok(!html.includes('class="photo"') && !html.includes("<img"));
  assert.ok(printHtml(r, () => "asset://p1.jpg").includes('<th class="photo">'));
});
