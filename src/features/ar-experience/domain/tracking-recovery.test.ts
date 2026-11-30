import test from "node:test";
import assert from "node:assert/strict";
import { recoveryState } from "./tracking-recovery.ts";

test("a single flow failure does not dispose playback; stale pose is hidden before media teardown", () => {
  assert.equal(recoveryState(1125,1000,1000,5500),"hold");
  assert.equal(recoveryState(1500,1000,1000,5500),"hidden");
  assert.equal(recoveryState(3501,1000,1000,5500),"lost");
});
test("neural confirmation expiry is enforced even when local flow succeeds", () => {
  assert.equal(recoveryState(6600,6500,1000,5500),"lost");
  assert.equal(recoveryState(6600,6500,6400,5500),"hold");
});
