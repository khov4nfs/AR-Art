import test from "node:test";
import assert from "node:assert/strict";
import { hasObjectAlpha } from "./foreground-alpha.ts";

test("reuse alpha only for images with meaningful transparent and visible regions", () => {
  const rgba = new Uint8ClampedArray(400);
  assert.equal(hasObjectAlpha(rgba), false);
  for (let i=3; i<rgba.length; i+=4) rgba[i]=255;
  assert.equal(hasObjectAlpha(rgba), false);
  for (let i=3; i<80; i+=4) rgba[i]=0;
  assert.equal(hasObjectAlpha(rgba), true);
  assert.equal(hasObjectAlpha(new Uint8ClampedArray(3)), false);
});
