import test from "node:test";
import assert from "node:assert/strict";
import { selectScannerReferences, selectScannerArtworks } from "./scanner-targets.ts";

function item(id: string, path = id, status: "published" | "draft" = "published") {
  return { id, status, targetImagePath: path, targetImageUrl: "https://assets.test/" + path, targetFileUrl: "https://assets.test/" + path + ".mind" };
}

test("scanner keeps only published artworks with distinct image targets", () => {
  assert.deepEqual(selectScannerArtworks([
    item("a", "same"), item("b", "same"), item("draft", "other", "draft"), item("c"),
  ]).map((work) => work.id), ["a", "c"]);
});

test("scanner includes all published targets by default", () => {
  const results = selectScannerArtworks(Array.from({ length: 12 }, (_, index) => item(String(index))));
  assert.equal(results.length, 12);
  assert.equal(selectScannerArtworks(results, 6).length, 6);
});

test("scanner ignores missing image assets and permits an empty catalog", () => {
  assert.deepEqual(selectScannerArtworks([]), []);
  assert.deepEqual(selectScannerArtworks([{ ...item("missing"), targetImageUrl: "" }]), []);
});


test("scanner accepts new object targets with no legacy MindAR file", () => {
  assert.equal(selectScannerArtworks([{ ...item("object"), targetFileUrl: "" }]).length, 1);
});


test("multi-angle references preserve product index and primary-first ordering", () => {
  const a = { targetImageUrl: "a1", additionalTargetImageUrls: ["a2", "a3", "a4"] };
  const b = { targetImageUrl: "b1", additionalTargetImageUrls: ["b2", "b3", "b4"] };
  assert.deepEqual(selectScannerReferences([a,b]).map(x => [x.index,x.targetImageUrl]), [[0,"a1"],[1,"b1"],[0,"a2"],[1,"b2"],[0,"a3"],[1,"b3"],[0,"a4"],[1,"b4"]]);
  assert.deepEqual(selectScannerReferences([a]).map(x => x.index), [0,0,0,0]);
  assert.deepEqual(selectScannerReferences([a,b], 2).map(x => x.targetImageUrl), ["a1","b1"]);
});

test("all 101 views remain selectable with the same product index", () => {
  const product = { targetImageUrl: "cover", additionalTargetImageUrls: Array.from({length:100}, (_, i) => "angle-" + i) };
  const refs = selectScannerReferences([product]);
  assert.equal(refs.length, 101);
  assert.equal(refs.at(-1)?.targetImageUrl, "angle-99");
  assert.ok(refs.every(ref => ref.index === 0));
});

test("universal scanner includes 100 published products and their additional angles", () => {
  const catalog = Array.from({length:100}, (_, i) => ({...item("product-"+i),additionalTargetImageUrls:["https://assets.test/angle-"+i]}));
  const selected = selectScannerArtworks(catalog);
  assert.equal(selected.length,100);
  const refs = selectScannerReferences(selected);
  assert.equal(refs.length,200);
  assert.equal(refs.at(-1)?.index,99);
});
