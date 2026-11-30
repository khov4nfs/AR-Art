import test from "node:test";
import assert from "node:assert/strict";
import { referenceKey, validReferenceFeatures, readReferenceFeatures } from "../public/ar/reference-feature-cache.mjs";
import { ASSET_RELEASE } from "../public/ar/physical-assets.mjs";
const frame = () => ({ rect:{x:0,y:0,w:1,h:1},rgba:new Uint8Array([1,2,3,4]).buffer,
  alpha:new Uint8Array([255]).buffer,originalRgba:new Uint8Array([5,6,7,8]).buffer });
test("reference cache is content addressed, including mask and original context",async () => {
  const a=frame(); const key=await referenceKey(a);
  assert.equal(key,await referenceKey(frame()));
  for (const field of ["rgba","alpha","originalRgba"]) {
    const b=frame(); new Uint8Array(b[field])[0]^=1;
    assert.notEqual(await referenceKey(b),key);
  }
  const b=frame(); b.rect.w=.5;
  assert.notEqual(await referenceKey(b),key);
  assert.equal(await referenceKey({rgba:a.rgba}),null);
});
test("invalid descriptor cache falls back to inference",async () => {
  const record={schema:"object-reference-v1",release:ASSET_RELEASE,patches:Array.from({length:8},()=>({x:.5,y:.5,vector:new Float32Array(384)}))};
  assert.equal(validReferenceFeatures(record),true);
  assert.equal(validReferenceFeatures({...record,release:"old"}),false);
  assert.equal(validReferenceFeatures({...record,patches:[]}),false);
  record.patches[0].vector[0]=NaN;
  assert.equal(validReferenceFeatures(record),false);
  assert.equal(await readReferenceFeatures(null),null);
});
