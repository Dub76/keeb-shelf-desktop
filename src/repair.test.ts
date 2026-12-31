import test from "node:test";
import assert from "node:assert/strict";
import { KINDS, KIND_ORDER } from "./fields.ts";
import { normalize } from "./relations.ts";
import type { Manifest } from "./relations.ts";
import { repair } from "./repair.ts";

const manifest = (lists: Record<string, unknown>) => ({ schemaVersion: 6, meta: { language: "de" }, lists: {}, boards: [], keycapSets: [], artisanSets: [], switchSets: [], photos: [], ...lists }) as unknown as Manifest;

test("an intact collection is not changed", () => {
  const m = manifest({
    lists: { keycapStatuses: ["Im Besitz"], custom: ["a"] },
    boards: [{ id: "b1", name: "Alpha", purchasePrice: 349.99, purchaseDate: 1, weightGrams: 1200, unknownField: { a: 1 }, photoIds: ["p1"], remark: "" }],
    keycapSets: [{ id: "k1", name: "Olivia", kits: ["Base", ""], kitPrices: { Base: 20 }, notes: "x" }],
    switchSets: [{ id: "s1", name: "Ink", quantity: 90, pins: "5", ledDiffuser: false, installations: [{ boardId: "b1", quantity: 70 }] }],
  });
  assert.deepEqual(repair(structuredClone(m)), m);
});

test("readable values are converted, unreadable ones are kept in the notes", () => {
  const m = repair(manifest({
    boards: [{ id: "b1", name: 65, purchasePrice: "349,99", weightGrams: {}, manufacturer: { a: 1 }, remark: "alt" }],
    keycapSets: [{ id: "k1", name: "K", kits: "Base", purchasePrice: true, kitPrices: { Base: "20", Alt: null } }],
    switchSets: [{ id: "s1", name: null, pins: 5, quantity: "90", installations: [null, { boardId: "b1", quantity: 1 }] }],
  }));
  assert.deepEqual(m.boards[0], { id: "b1", name: "65", purchasePrice: 349.99, remark: 'alt\nUnlesbarer Wert bei „Hersteller“: {"a":1}' });
  assert.deepEqual([m.keycapSets[0].kits, m.keycapSets[0].purchasePrice, m.keycapSets[0].kitPrices], [["Base"], undefined, { Base: 20 }]);
  assert.ok(m.keycapSets[0].notes.includes("Unlesbarer Wert bei „Preis (EUR)“: true"));
  const s = m.switchSets[0];
  assert.deepEqual([s.name, s.pins, s.quantity, s.installations], ["", "5", 90, [{ boardId: "b1", quantity: 1 }]]);
});

test("any JSON value in any field can be loaded", () => {
  for (const bad of [null, 5, "x", true, {}, { a: null }, [], [null], [{}]]) {
    for (const kind of KIND_ORDER) {
      for (const key of [...KINDS[kind].fields.map((f) => f.key), "photoIds", "mainPhotoId", "importWarnings", "externalImageUrls"]) {
        assert.doesNotThrow(() => normalize(repair(manifest({ [kind]: [{ id: "x1", name: "X", [key]: structuredClone(bad) }] }))), `${kind}.${key} = ${JSON.stringify(bad)}`);
      }
    }
    for (const key of ["meta", "lists", "photos"]) if (!Array.isArray(bad)) assert.doesNotThrow(() => normalize(repair(manifest({ [key]: bad }))), key);
  }
  const sets = repair(manifest({ keycapSets: ["vorhanden", "Ordered", "Im Group Buy"].map((status, n) => ({ id: `k${n}`, name: "K", status })) }));
  assert.deepEqual(sets.keycapSets.map((k: { status: string }) => k.status), ["owned", "ordered", "Im Group Buy"]);
  assert.doesNotThrow(() => normalize(repair({ schemaVersion: 6 } as unknown as Manifest)));
});
