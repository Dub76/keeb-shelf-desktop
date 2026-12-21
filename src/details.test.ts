import test from "node:test";
import assert from "node:assert/strict";
import { exportCsv } from "./csv.ts";
import { clearImportWarnings } from "./relations.ts";
import { details } from "./report.ts";

const manifest = () => ({
  boards: [{ id: "b1", name: "Jane", format: "TKL", purchasePrice: 0 }],
  keycapSets: [], artisanSets: [], pcbs: [], photos: [],
  switchSets: [
    { id: "s1", name: "Ink", quantity: 90, notes: "Lubed", importWarnings: ["Row 3: unknown board"], installations: [{ boardId: "b1", quantity: 70 }] },
    { id: "s2", name: "Alpaca", quantity: 10, installations: [] },
  ],
});

test("details show filled-in values with relations, without name and notes", () => {
  const m = manifest();
  const board = new Map(details("boards", m.boards[0], m).map((d) => [d.label, d.value]));
  assert.equal(board.get("Format"), "TKL");
  assert.equal(board.get("Switches"), "Ink");
  assert.ok(!board.has("Hersteller") && !board.has("Name"));
  const ink = new Map(details("switchSets", m.switchSets[0], m).map((d) => [d.label, d.value]));
  assert.equal(ink.get("Verfügbar"), "20");
  assert.ok(!ink.has("Notizen"));
});

test("cleared import warnings stay in the notes and the source is unchanged", () => {
  const m = manifest();
  const s = clearImportWarnings(m, "s1", "Removed:", 5).switchSets[0];
  assert.deepEqual([s.notes, s.importWarnings, s.updatedAt], ["Lubed\n\nRemoved:\n- Row 3: unknown board", [], 5]);
  assert.equal(m.switchSets[0].importWarnings!.length, 1);
});

test("csv export of a selection holds only its entries", () => {
  const rows = exportCsv(manifest(), "switchSets", ["s2"]).trim().split("\n");
  assert.equal(rows.length, 2);
  assert.ok(rows[1].includes("Alpaca"));
});
