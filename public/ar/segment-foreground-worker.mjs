import { ASSET_BASE, SEGMENT_MODEL_ID } from "./physical-assets.mjs";
import { selectCentralMask } from "./foreground-mask.mjs";

self.onmessage = async ({ data }) => {
  let model;
  try {
    const { width, height, rgba } = data;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width * height > 1024 * 1024 || rgba.byteLength !== width * height * 4) throw new Error("Invalid segmentation image");
    const base = new URL(ASSET_BASE, self.location.origin).href;
    const { SamModel, AutoProcessor, RawImage, Tensor, env } = await import(base + "runtime/transformers.min.js");
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = base + "models/";
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.wasmPaths = base + "runtime/";
    const options = { local_files_only: true, device: "wasm", dtype: "q8" };
    model = await SamModel.from_pretrained(SEGMENT_MODEL_ID, options);
    const processor = await AutoProcessor.from_pretrained(SEGMENT_MODEL_ID, options);
    const pixels = new Uint8ClampedArray(rgba);
    const rgb = new Uint8ClampedArray(width * height * 3);
    for (let i = 0; i < width * height; i++) rgb.set(pixels.subarray(i * 4, i * 4 + 3), i * 3);
    const image = new RawImage(rgb, width, height, 3);
    // Central prompts, including the lower half (e.g. a ceramic pot).
    // Three independent point groups share the image encoder.
    const points = [[width * .50, height * .50], [width * .50, height * .65], [width * .50, height * .80]];
    const inputs = await processor(image, { input_points: [[[width * .5, height * .5]]] });
    const [rh, rw] = inputs.reshaped_input_sizes[0];
    inputs.input_points = new Tensor("float32", Float32Array.from(points.flatMap(p => [p[0] * rw / width, p[1] * rh / height])), [1, points.length, 1, 2]);
    inputs.input_labels = new Tensor("int64", BigInt64Array.from(points.map(() => 1n)), [1, points.length, 1]);
    const output = await model(inputs);
    const masks = await processor.post_process_masks(output.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
    const tensor = masks[0];
    const alpha = selectCentralMask(tensor.data, width, height, output.iou_scores?.data ?? []);
    self.postMessage({ ok: true, alpha: alpha.buffer }, [alpha.buffer]);
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    if (model) await model.dispose().catch(() => {});
  }
};
