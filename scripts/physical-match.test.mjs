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
  assert.equal(choosePhysicalMatch([reference, { ...reference }], frame)?.index, 7);
  assert.equal(choosePhysicalMatch([reference, { ...reference }, { ...reference, index: 8 }], frame), null);
});

test("debug reports the matching gate without changing recognition", () => {
  const diagnostic = {};
  assert.equal(choosePhysicalMatch([{ index: 0, rect, patches: [] }], [], diagnostic), null);
  assert.equal(diagnostic.reason, "no_geometric_match");
  assert.equal(diagnostic.references[0].reason, "too_few_patches");
  assert.equal(diagnostic.references[0].referencePatches, 0);
});

test("separate wall and tabletop backgrounds are rejected without removing the foreground", () => {
  const data = new Float32Array(257 * 3);
  const full = { x: 0, y: 0, w: 1, h: 1 };
  for (let i = 1; i < 257; i++) {
    const col = (i - 1) % 16, row = Math.floor((i - 1) / 16);
    const foreground = col >= 5 && col <= 10 && row >= 3 && row <= 12;
    data[i * 3 + (foreground ? 2 : row >= 11 ? 1 : 0)] = 1;
  }
  const patches = normalizedPatches(data, [1, 257, 3], full);
  const stats = {};
  const result = foregroundPatches(patches, full, stats);
  assert.equal(result.length, 60);
  assert.ok(result.every(p => p.vector[2] === 1));
  assert.ok(stats.backgroundRejected > 0);
  assert.equal(stats.foregroundPatches, 60);
});

test("a single subject-like border patch does not erase the centered object", () => {
  const full = { x: 0, y: 0, w: 1, h: 1 };
  const data = new Float32Array(257 * 2);
  for (let i = 1; i < 257; i++) {
    const col = (i - 1) % 16, row = Math.floor((i - 1) / 16);
    data[i * 2 + (i === 1 || (col >= 5 && col <= 10 && row >= 3 && row <= 12) ? 1 : 0)] = 1;
  }
  assert.equal(foregroundPatches(normalizedPatches(data, [1, 257, 2], full), full).length, 60);
});

import { selectCentralMask, maskedPatches } from "../public/ar/foreground-mask.mjs";
test("central segmentation rejects a full-scene mask and preserves object coordinates", () => {
  const side = 224, n = side * side;
  const data = new Int8Array(n * 2).fill(1, 0, n);
  for (let y=60;y<190;y++) for(let x=75;x<145;x++) data[n+y*side+x]=1;
  const alpha = selectCentralMask(data, side, side, [.99,.8]);
  assert.equal(alpha[0],0);
  assert.equal(alpha[120*side+100],255);
  const points = [{x:.5,y:.5},{x:.1,y:.1},{x:.5,y:.95}];
  assert.deepEqual(maskedPatches(points,alpha,side),[points[0]]);
  assert.throws(() => selectCentralMask(data.subarray(0,n),side,side), /No reliable/);
});

test("original-context descriptors can recover the same masked coordinates without adding background points", () => {
  const patches = coords.map((p, i) => ({ ...p, vector: new Float32Array(13), contextVector: Float32Array.from({length:13}, (_, j) => i === j ? 1 : 0) }));
  for (const p of patches) p.vector[12] = 1;
  const frame = patches.map(p => ({ x:p.x*.8+.12, y:p.y*.8+.05, vector:p.contextVector }));
  const match = choosePhysicalMatch([{ index:7, rect, patches }],frame);
  assert.equal(match?.index,7);
  assert.equal(match?.pairs.length,12);
});


test("single matcher accepts a full-photo match only with consistent foreground support", () => {
  const full = {x:0,y:0,w:1,h:1};
  const points = Array.from({length:24},(_,i)=>({x:.12+i%4*.24,y:.10+Math.floor(i/4)*.15}));
  const scenePatches = points.map((p,i)=>({...p,foreground:i<16,vector:Float32Array.from({length:25},(_,j)=>i===j?1:0)}));
  const patches = scenePatches.filter(p=>p.foreground).map(p=>({...p,vector:Float32Array.from({length:25},(_,j)=>j===24?1:0)}));
  const reference = {index:3,rect:full,patches,scenePatches};
  const frame = scenePatches.map(p=>({...p,x:p.x*.9+.05,y:p.y*.9+.05}));
  const match=choosePhysicalMatch([reference],frame);
  assert.equal(match?.index,3);
  assert.equal(match?.strategy,"photo");
  const noObject=scenePatches.map(p=>({...p,foreground:false}));
  assert.equal(choosePhysicalMatch([{...reference,scenePatches:noObject}],frame),null);
  assert.equal(choosePhysicalMatch([reference,{...reference,index:4}],frame),null);
});


test("narrow masked product uses its own coverage while preserving the original overlay pose", () => {
  const full={x:0,y:0,w:1,h:1};
  const points=Array.from({length:12},(_,i)=>({x:.4375+(i%3)/16,y:.25+Math.floor(i/3)/8}));
  const matches=points.map(from=>({from,to:{x:from.x*.8+.1,y:from.y*.8+.1},score:.9}));
  assert.equal(fitPhysicalPose(matches,full),null);
  const stats={};
  const pose=fitPhysicalPose(matches,full,stats,points);
  assert.ok(pose);
  assert.ok(Math.abs(pose.width-.8)<1e-6);
  assert.ok(Math.abs(pose.x-.5)<1e-6);
  assert.deepEqual(pose.referenceRect,full);
  assert.equal(fitPhysicalPose(matches,full,{},[...points,{x:.01,y:.1},{x:.99,y:.9}]),null);
  assert.equal(fitPhysicalPose(matches.slice(0,7),full,{},points),null);
  const line=Array.from({length:12},(_,i)=>({x:.4+i*.012,y:.2+i*.04}));
  assert.equal(fitPhysicalPose(line.map(from=>({from,to:from,score:.9})),full,{},line),null);
});
