import test from "node:test";
import assert from "node:assert/strict";
import { readStartupCheckpoint, writeStartupCheckpoint } from "./startup-checkpoint.ts";

test("cold-start phase survives a reconstructed scanner and records normal completion", () => {
  const map = new Map<string,string>();
  const storage = { getItem: (k:string) => map.get(k) ?? null, setItem: (k:string,v:string) => { map.set(k,v); } };
  writeStartupCheckpoint(storage,"sam_inference","pending",100);
  assert.deepEqual(readStartupCheckpoint(storage),{phase:"sam_inference",state:"pending",at:100});
  writeStartupCheckpoint(storage,"camera_ready","ready",200);
  assert.equal(readStartupCheckpoint(storage)?.state,"ready");
  writeStartupCheckpoint(storage,"https://private.invalid","pending",300);
  assert.equal(readStartupCheckpoint(storage)?.phase,"camera_ready");
});
test("storage rejection never blocks camera startup", () => {
  const storage = {getItem(){throw new Error("denied")},setItem(){throw new Error("denied")}};
  assert.equal(readStartupCheckpoint(storage),null);
  assert.doesNotThrow(()=>writeStartupCheckpoint(storage,"dino_loading","pending"));
});
