import test from "node:test";
import assert from "node:assert/strict";
import { fitPhysicalPose, foregroundPatches, choosePhysicalMatch, normalizedPatches } from "../public/ar/physical-match.mjs";

const rect = { x: 0.2, y: 0, w: 0.6, h: 1 };
const coords = Array.from({ length: 12 }, (_, i) => ({ x: 0.34 + i % 3 * 0.13, y: 0.16 + Math.floor(i / 3) * 0.19 }));
const pairs = coords.map(from => ({ from, to: { x: from.x * 0.8 + 0.12, y: from.y * 0.8 + 0.05 }, score: 0.9 }));
test("physical pose estimates original reference center and scale despite outliers", () => {
  const match = fitPhysicalPose([...pairs, { from: {x: 0.1,y: 0.1}, to: {x: 0.8,y: 0.9}, score: 0.8 }], rect);
  assert.ok(match);
  assert.ok(Math.abs(match.x - 0.52) < 0.001);
  assert.ok(Math.abs(match.y - 0.45) < 0.001);
  assert.ok(Math.abs(match.width - 0.48) < 0.001);
});
test("physical pose rejects too few points and geometrically unrelated matches", () => {
  assert.equal(fitPhysicalPose(pairs.slice(0, 6), rect), null);
  assert.equal(fitPhysicalPose(pairs.map(p => ({ ...p, to: { x: 0.5, y: 0.5 } })), rect), null);
});
test("border background is excluded and feature vectors are normalized", () => {
  const data = new Float32Array(257 * 2);
  for (let i = 1; i < 257; i++) {
    const col = (i - 1) % 16, row = Math.floor((i - 1) / 16);
    data[i * 2 + (col >= 5 && col <= 10 && row >= 3 && row <= 12 ? 1 : 0)] = 3;
  }
  const patches = normalizedPatches(data, [1, 257, 2], {x:0,y:0,w:1,h:1});
  const foreground = foregroundPatches(patches, {x:0,y:0,w:1,h:1});
  assert.equal(foreground.length, 60);
  assert.ok(foreground.every(p => p.vector[1] === 1));
});
test("identical catalog matches are rejected rather than choosing a random product", () => {
  const patches = coords.map((p, i) => ({ ...p, vector: Float32Array.from(coords.map((_, j) => i === j ? 1 : 0)) }));
  const frame = patches.map(p => ({ ...p, x: p.x * 0.8 + 0.12, y: p.y * 0.8 + 0.05 }));
  const reference = { index: 7, rect, patches };
  assert.equal(choosePhysicalMatch([reference], frame)?.index, 7);
  assert.equal(choosePhysicalMatch([reference, { ...reference, index: 8 }], frame), null);
});

test("debug reports the matching gate without changing recognition", () => {
  const diagnostic = {};
  assert.equal(choosePhysicalMatch([{ index: 0, rect, patches: [] }], [], diagnostic), null);
  assert.equal(diagnostic.reason, "no_geometric_match");
  assert.equal(diagnostic.references[0].reason, "too_few_patches");
  assert.equal(diagnostic.references[0].referencePatches, 0);
});
