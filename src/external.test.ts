import test from "node:test";
import assert from "node:assert/strict";
import { externalImages, fileNameOf, hostOf, keepExternalImages } from "./external.ts";

test("lists cover and further images once", () => {
  assert.deepEqual(externalImages({ coverUrl: "https://a/1", externalImageUrls: ["https://a/1", "", "https://a/2"] }), ["https://a/1", "https://a/2"]);
  assert.deepEqual(externalImages({}), []);
});

test("names photos after the address, also for broken ones", () => {
  assert.equal(fileNameOf("https://x.example/a/GMK%20Olivia.jpg?w=1"), "GMK Olivia.jpg");
  assert.equal(fileNameOf("https://x.example/"), "x.example");
  assert.equal(fileNameOf("https://x.example/%E0.jpg"), "x.example");
  assert.equal(hostOf("nonsense"), "nonsense");
});

test("keeps failed addresses only", () => {
  const item = { coverUrl: "https://a/1", externalImageUrls: ["https://a/1", "https://a/2"] };
  keepExternalImages(item, ["https://a/2"]);
  assert.deepEqual(item, { coverUrl: "", externalImageUrls: ["https://a/2"] });
  const bare = {};
  keepExternalImages(bare, []);
  assert.deepEqual(bare, {});
});
