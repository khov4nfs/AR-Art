import test from "node:test";
import assert from "node:assert/strict";
import { resolveTrackingMode } from "./tracking-mode.ts";

test("mobile WebKit uses isolated physical mode without compiling planar targets", () => {
  assert.equal(resolveTrackingMode("", "iPhone Safari", 5), "physical");
  assert.equal(resolveTrackingMode("", "Macintosh Safari", 5), "physical");
  assert.equal(resolveTrackingMode("", "Macintosh Safari", 0), "hybrid");
  assert.equal(resolveTrackingMode("?debug=1&tracking=physical", "Chrome", 0), "physical");
  assert.equal(resolveTrackingMode("?tracking=planar", "iPhone Safari", 5), "planar");
});
