// Keep the same models, tensor dimensions, quantization and matcher.
 // ONNX Runtime WASM supports these session options; trade arena/pattern
 // reuse for a lower retained allocation footprint on memory-limited WebKit.
export function modelOptions() {
  return {
    local_files_only: true,
    device: "wasm",
    dtype: "q8",
    session_options: { enableCpuMemArena: false, enableMemPattern: false },
  };
}

export function configureRuntime(env, base) {
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = base + "models/";
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.wasmPaths = base + "runtime/";
}
