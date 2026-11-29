import { normalizedPatches, foregroundPatches, choosePhysicalMatch } from "./physical-match.mjs";

// Pinned model and library. Inference runs in this worker on-device; no camera
// pixels are passed to the model host or to EVERIE's server.
import { ASSET_BASE, MODEL_ID } from "./physical-assets.mjs";
const SIDE = 224;
let runtime;
const references = [];

async function getRuntime() {
  runtime ??= (async () => {
    const base = new URL(ASSET_BASE, self.location.origin).href;
    const { AutoModel, Tensor, env } = await import(base + "runtime/transformers.min.js");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = base + "models/";
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.wasmPaths = base + "runtime/";
    const model = await AutoModel.from_pretrained(MODEL_ID, { local_files_only: true, device: "wasm", dtype: "q8" });
    return { model, Tensor };
  })();
  return runtime;
}

async function features(frame) {
  const { model, Tensor } = await getRuntime();
  const pixels = new Float32Array(3 * SIDE * SIDE);
  const rgba = new Uint8ClampedArray(frame.rgba);
  const means = [0.485, 0.456, 0.406], stds = [0.229, 0.224, 0.225];
  for (let c = 0; c < 3; c++) for (let p = 0; p < SIDE * SIDE; p++) {
    pixels[c * SIDE * SIDE + p] = (rgba[p * 4 + c] / 255 - means[c]) / stds[c];
  }
  const result = await model({ pixel_values: new Tensor("float32", pixels, [1, 3, SIDE, SIDE]) });
  const output = result.last_hidden_state;
  if (!output) throw new Error("DINO model did not return patch descriptors");
  return normalizedPatches(output.data, output.dims, frame.rect);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.kind === "reference") {
      const patches = foregroundPatches(await features(data.frame), data.frame.rect);
      if (patches.length >= 8) references.push({ index: data.index, rect: data.frame.rect, patches });
      self.postMessage({ id: data.id, ok: true });
    } else if (data.kind === "scan") {
      const match = references.length ? choosePhysicalMatch(references, await features(data.frame)) : null;
      self.postMessage({ id: data.id, ok: true, match });
    }
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: error instanceof Error ? error.message : "Physical matcher failed" });
  }
};
