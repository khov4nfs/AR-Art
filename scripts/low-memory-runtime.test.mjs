import test from "node:test";
import assert from "node:assert/strict";
import { configureRuntime, modelOptions } from "../public/ar/low-memory-runtime.mjs";
test("keep q8 WASM inference local and limit worker memory retention", () => {
  const env = {backends:{onnx:{wasm:{}}}};
  configureRuntime(env,"/ar/assets/version/");
  assert.equal(env.allowRemoteModels,false);
  assert.equal(env.backends.onnx.wasm.numThreads,1);
  assert.equal(env.backends.onnx.wasm.proxy,false);
  assert.equal(modelOptions().dtype,"q8");
  assert.equal(modelOptions().session_options.enableCpuMemArena,false);
  assert.equal(modelOptions().session_options.enableMemPattern,false);
});
