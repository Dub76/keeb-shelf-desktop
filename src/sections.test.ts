import test from "node:test";
import assert from "node:assert/strict";
import { KINDS, SECTIONS } from "./fields.ts";

test("every field is in exactly one editor section", () => {
  for (const [kind, def] of Object.entries(KINDS)) {
    const keys = SECTIONS[kind as keyof typeof SECTIONS].flatMap(([, k]) => k);
    assert.deepEqual([...keys].sort(), def.fields.map((f) => f.key).sort(), kind);
  }
});
