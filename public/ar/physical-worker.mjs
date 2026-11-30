import { maskedPatches } from "./foreground-mask.mjs";
import { referenceKey, readReferenceFeatures, writeReferenceFeatures } from "./reference-feature-cache.mjs";
import { normalizedPatches, choosePhysicalMatch } from "./physical-match.mjs";

// Pinned model and library. Inference runs in this worker on-device; no camera
// pixels are passed to the model host or to EVERIE's server.
import { ASSET_BASE, MODEL_ID } from "./physical-assets.mjs";
const SIDE = 224;
let runtime;
const references = [];
let stage = "idle";
function report(value) { stage = value; self.postMessage({ kind: "progress", stage }); }

async function getRuntime() {
  runtime ??= (async () => {
    report("runtime_import");
    const base = new URL(ASSET_BASE, self.location.origin).href;
    const { AutoModel, Tensor, env } = await import(base + "runtime/transformers.min.js");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = base + "models/";
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.wasmPaths = base + "runtime/";
    report("model_loading");
    const model = await AutoModel.from_pretrained(MODEL_ID, { local_files_only: true, device: "wasm", dtype: "q8" });
    report("model_ready");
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
  report("inference");
  const input = new Tensor("float32", pixels, [1, 3, SIDE, SIDE]);
  let result;
  try {
    result = await model({ pixel_values: input });
    const output = result.last_hidden_state;
    if (!output) throw new Error("DINO model did not return patch descriptors");
    return normalizedPatches(output.data, output.dims, frame.rect);
  } finally {
    // normalizedPatches copies the descriptors; release ONNX tensor handles.
    for (const tensor of new Set(Object.values(result ?? {}))) tensor?.dispose?.();
    input.dispose?.();
  }
}

self.onmessage = async ({ data }) => {
  const started = performance.now();
  try {
    if (data.kind === "reference") {
      const background = {};
      if (!data.frame.alpha) throw new Error("Foreground mask required");
      // Initialize DINO before the camera/renderer even on a cache hit.
      // Cache only published reference descriptors, never live camera frames.
      await getRuntime();
      const key = await referenceKey(data.frame).catch(() => null);
      const cached = await readReferenceFeatures(key);
      if (cached) {
        references.push({ index: data.index, rect: data.frame.rect, patches: cached.patches, scenePatches: cached.scenePatches });
        self.postMessage({ id: data.id, ok: true, diagnostics: { index: data.index, referencePatches: cached.patches.length,
          accepted: true, cache: "hit", maskSource: "segmented-object", ms: Math.round(performance.now()-started) } });
        return;
      }
      const patches = maskedPatches(await features(data.frame), new Uint8Array(data.frame.alpha), SIDE, background);
      // DINO patch embeddings include surrounding visual context. Keep an
      // original-context descriptor at the same masked coordinates as well as
      // the neutral-background descriptor. Never admit background-only patches.
      let scenePatches;
      if (data.frame.originalRgba) {
        const contextual = await features({ ...data.frame, rgba: data.frame.originalRgba });
        const byPosition = new Map(contextual.map(p => [p.x + ":" + p.y, p.vector]));
        for (const patch of patches) patch.contextVector = byPosition.get(patch.x + ":" + patch.y);
        background.contextPatches = patches.filter(p => p.contextVector).length;
        // Same DINO inference and coordinates; complete photo can help a
        // printed/screen image, but only foreground-supported matches pass.
        const foreground = new Set(patches.map(p => p.x + ":" + p.y));
        scenePatches = contextual.map(p => ({ ...p, foreground: foreground.has(p.x + ":" + p.y) }));
      }
      background.maskSource = "segmented-object";
      if (patches.length >= 8) {
        references.push({ index: data.index, rect: data.frame.rect, patches, scenePatches });
        await writeReferenceFeatures(key, patches, scenePatches);
      }
      background.cache = "miss";
      self.postMessage({ id: data.id, ok: true, diagnostics: { ...background, index: data.index, referencePatches: patches.length, accepted: patches.length >= 8, ms: Math.round(performance.now() - started) } });
    } else if (data.kind === "scan") {
      const diagnostics = { reason: "no_references" };
      const match = references.length ? choosePhysicalMatch(references, await features(data.frame), diagnostics) : null;
      self.postMessage({ id: data.id, ok: true, match, diagnostics: { ...diagnostics, ms: Math.round(performance.now() - started) } });
    }
  } catch (error) {
    self.postMessage({ id: data.id, ok: false, error: stage + ": " + (error instanceof Error ? error.message : "Physical matcher failed") });
  }
};
