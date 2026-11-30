// Shared version contract between the installer and the browser worker.
export const TRANSFORMERS_VERSION = "3.8.1";
export const MODEL_ID = "Xenova/dinov2-small";
export const MODEL_REVISION = "a5406bdfce9ac07eb3dc08dd05cbea034f4648d8";
export const SEGMENT_MODEL_ID = "Xenova/slimsam-77-uniform";
export const SEGMENT_MODEL_REVISION = "5850ab45f587c112167512ffef949107115e26a0";
export const SEGMENT_MODEL_FILES = ["config.json", "preprocessor_config.json", "quantize_config.json", "onnx/vision_encoder_quantized.onnx", "onnx/prompt_encoder_mask_decoder_quantized.onnx"];
export const ASSET_RELEASE = "transformers-" + TRANSFORMERS_VERSION + "-dino-" + MODEL_REVISION + "-sam-" + SEGMENT_MODEL_REVISION;
export const ASSET_BASE = "/ar/assets/" + ASSET_RELEASE + "/";
export const RUNTIME_FILES = [
  "transformers.min.js",
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
];
export const MODEL_FILES = [
  "config.json",
  "preprocessor_config.json",
  "quantize_config.json",
  "onnx/model_quantized.onnx",
];
export const REQUIRED_FILES = [
  ...RUNTIME_FILES.map(file => "runtime/" + file),
  ...MODEL_FILES.map(file => "models/" + MODEL_ID + "/" + file),
  ...SEGMENT_MODEL_FILES.map(file => "models/" + SEGMENT_MODEL_ID + "/" + file),
];
