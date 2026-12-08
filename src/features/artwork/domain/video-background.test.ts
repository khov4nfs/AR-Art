import test from "node:test";
import assert from "node:assert/strict";
import { packedAlphaFilter } from "./video-background.ts";
test("video conversion extracts original alpha and never applies a color key",()=>{
  const filter=packedAlphaFilter();
  assert.match(filter,/format=rgba,split=2/);
  assert.match(filter,/alphaextract/);
  assert.match(filter,/hstack=inputs=2/);
  assert.doesNotMatch(filter,/colorkey|chromakey|lumakey/);
});
