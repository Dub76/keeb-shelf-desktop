import test from "node:test";
import assert from "node:assert/strict";
import { keepKitPrices, movePhotoOnto, normalize, parseDate, parsePrice, availableSwitches, type Manifest } from "./relations.ts";

function manifest(): Manifest {
  return {
    schemaVersion: 6,
    boards: [{ id: "b1", name: "B1", keycapSetId: "k1", photoIds: [] }, { id: "b2", name: "B2", photoIds: [] }],
    keycapSets: [{ id: "k1", name: "GMK Olivia", photoIds: [] }],
    artisanSets: [{ id: "a1", mountedBoardId: "gone", photoIds: [] }],
    switchSets: [{ id: "s1", quantity: 90, installations: [{ boardId: "b2", quantity: 70 }, { boardId: "b1", quantity: 10 }, { boardId: "gone", quantity: 5 }], photoIds: [] }],
    pcbs: [],
    photos: [{ id: "p1", ownerType: "board", ownerId: "b1" }, { id: "p2", ownerType: "board", ownerId: "deleted" }],
  };
}

test("mirrors keycap and switch relations", () => {
  const m = normalize(manifest());
  assert.equal(m.keycapSets[0].mountedBoardId, "b1");
  assert.deepEqual(m.switchSets[0].installations, [{ boardId: "b1", quantity: 10 }, { boardId: "b2", quantity: 70 }]);
  assert.equal(m.switchSets[0].mountedBoardId, "b1");
  assert.deepEqual(m.boards[1].switchSetQuantities, { s1: 70 });
  assert.equal(m.boards[1].switchSetId, "s1");
  assert.equal(availableSwitches(m.switchSets[0]), 10);
});

test("drops dangling references and orphan photos", () => {
  const m = normalize(manifest());
  assert.equal(m.artisanSets[0].mountedBoardId, undefined);
  assert.deepEqual(m.photos.map((p) => p.id), ["p1"]);
  assert.deepEqual(m.boards[0].photoIds, ["p1"]);
  assert.equal(m.boards[0].mainPhotoId, "p1");
  assert.equal("pcbs" in m, false);
});

test("moves a photo to the place of another one and keeps that order when saving", () => {
  const ids = ["p1", "p2", "p3"];
  assert.deepEqual(movePhotoOnto(ids, "p1", "p3"), ["p2", "p3", "p1"]);
  assert.deepEqual(movePhotoOnto(ids, "p3", "p1"), ["p3", "p1", "p2"]);
  assert.deepEqual(movePhotoOnto(ids, "p2", "p2"), ids);
  assert.deepEqual(movePhotoOnto(ids, "other", "p1"), ids);
  assert.deepEqual(movePhotoOnto(ids, "p1", "other"), ids);
  const m = manifest();
  m.photos = ids.map((id) => ({ id, ownerType: "board", ownerId: "b1" }));
  m.boards[0].photoIds = movePhotoOnto(ids, "p3", "p1");
  assert.deepEqual(normalize(m).boards[0].photoIds, ["p3", "p1", "p2"]);
});

test("parses prices like the macOS app", () => {
  assert.equal(parsePrice("349,99"), 349.99);
  assert.equal(parsePrice("1.234,50"), 1234.5);
  assert.equal(parsePrice("1,234.50"), 1234.5);
  assert.equal(parsePrice("1.234"), 1234);
  assert.equal(parsePrice("349 €"), 349);
  assert.equal(parsePrice("abc"), undefined);
  assert.equal(parsePrice("-5"), undefined);
});

test("parses German dates", () => {
  assert.equal(new Date(parseDate("29.11.2026")!).getDate(), 29);
  assert.equal(parseDate("31.02.2026"), undefined);
  assert.equal(parseDate("2026-11-29"), undefined);
});

test("a renamed kit keeps its price, a removed one does not pass it on", () => {
  const start = { Base: "120", Novelties: "45" };
  const renamed = keepKitPrices(start, ["Base", "Novelties"], ["Base", "Novelty"]);
  assert.deepEqual(renamed, { Base: "120", Novelty: "45" });
  const cleared = keepKitPrices(renamed, ["Base", "Novelty"], ["Base", ""]);
  assert.deepEqual(keepKitPrices(cleared, ["Base", ""], ["Base", "Accents"]), { Base: "120", Accents: "45" });
  assert.deepEqual(keepKitPrices(cleared, ["Base", ""], ["Base"]), { Base: "120" });
  assert.deepEqual(keepKitPrices(start, ["Base", "Novelties"], ["Novelties", "Base"]), start);
});

test("a kit keeps its price when its name passes another kit's name while typing", () => {
  const type = (prices: Record<string, string>, ...steps: string[][]) =>
    steps.slice(1).reduce((p, lines, n) => keepKitPrices(p, steps[n], lines), prices);
  assert.deepEqual(type({ Base2: "20" }, ["Base", "Base2"], ["Base", "Base"], ["Base", "Base3"]), { Base3: "20" });
  assert.deepEqual(type({ Base: "100", Base2: "20" }, ["Base", "Base2"], ["Base", "Base"], ["Base", "Base3"]), { Base: "100", Base3: "20" });
  assert.deepEqual(type({ Base: "100", Base2: "20" }, ["Base2", "Base"], ["Base", "Base"], ["Base3", "Base"]), { Base: "100", Base3: "20" });
  // The other kit is renamed while the name is doubled.
  assert.deepEqual(type({ Base: "100", Base2: "20" }, ["Base", "Base2"], ["Base", "Base"], ["Core", "Base"]), { Core: "100", Base: "20" });
  // The price of a removed kit does not replace the one of the renamed kit.
  assert.deepEqual(type({ Base: "100", Base2: "20" }, ["Base", "Base2"], ["Base"], ["Base2"], ["Base25"]), { Base25: "100" });
});
