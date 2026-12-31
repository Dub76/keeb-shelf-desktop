import test from "node:test";
import assert from "node:assert/strict";
import { KINDS, type Kind } from "./fields.ts";
import { hiddenValues, hideValue, unhideEntered } from "./lists.ts";
import type { Manifest } from "./relations.ts";

const field = (kind: Kind, key: string) => KINDS[kind].fields.find((f) => f.key === key)!;
const manifest = (): Manifest => ({
  lists: { boardLayouts: ["Alice", "ISO"] },
  boards: [{ id: "b1", name: "Eins", layout: "ISO", plate: "FR4" }],
  keycapSets: [], artisanSets: [], switchSets: [], photos: [],
});

test("a deleted value leaves the list but not the entry, under the names of the macOS app", () => {
  const m = manifest();
  const next = hideValue(m, "boards", field("boards", "layout"), "iso");
  assert.deepEqual(next.lists, { boardLayouts: ["Alice"], "hidden.boardLayouts": ["iso"] });
  assert.equal(next.boards[0].layout, "ISO");
  assert.ok(hiddenValues(next, "boards", field("boards", "layout"))("ISO"));
  assert.ok(!hiddenValues(next, "boards", field("boards", "format"))("ISO"));
  assert.deepEqual(m, manifest(), "the source stays unchanged");
  assert.deepEqual(hideValue(next, "boards", field("boards", "layout"), "ISO").lists, next.lists);
});

test("both plate fields share one list", () => {
  const next = hideValue(manifest(), "boards", field("boards", "sparePlates"), "FR4");
  assert.ok(hiddenValues(next, "boards", field("boards", "plate"))("FR4"));
});

test("a deleted value returns when entered again, not when an entry that has it is saved", () => {
  const hidden = hideValue(manifest(), "boards", field("boards", "layout"), "ISO");
  const saved = structuredClone(hidden);
  saved.boards[0].remark = "neu";
  assert.deepEqual(unhideEntered(hidden, saved).lists["hidden.boardLayouts"], ["ISO"]);
  const entered = structuredClone(hidden);
  entered.boards.push({ id: "b2", name: "Zwei", layout: "iso" });
  assert.equal(unhideEntered(hidden, entered).lists["hidden.boardLayouts"], undefined);
});
