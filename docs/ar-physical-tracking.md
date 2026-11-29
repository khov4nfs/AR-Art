# Single-reference hybrid AR

The original published image, .mind file, video and QR remain unchanged. Both gallery and individual scanners pass the same published image URL into the optional physical matcher. There is no additional upload or data migration.

MindAR remains the primary planar tracker. After 1.2 seconds without a planar match, an on-device module worker loads a pinned DINOv2-small model (quantized ONNX/WASM) and extracts normalized patch embeddings from the existing images. Border-background suppression is a heuristic, not SAM segmentation. Mutual nearest-neighbor matching, similarity-pose consensus, coverage/ambiguity checks, and two consecutive compatible detections are required before triggering the existing recognition callback. A small local patch-flow tracker bridges inference frames; pose expires on lost flow or stale confirmation. Rendering is an approximate camera-facing similarity pose (translation, scale, roll), not metric 6DoF or 360-degree tracking.

The worker imports Transformers.js 3.8.1 from jsDelivr and pinned Xenova/dinov2-small revision a5406bdfce9ac07eb3dc08dd05cbea034f4648d8 from Hugging Face. Network access is needed for the first model/runtime load. No camera pixels are uploaded. Failure of the optional worker leaves MindAR usable. MindAR has priority and hides the physical overlay immediately. One sequential worker per session, at most six existing artworks, and 224x224 frames bound resource use. Mobile inference speed, accuracy and memory have not been benchmarked yet. For deployments that block external CDNs, the pinned runtime/model must be hosted locally before enabling the physical fallback.

## Acceptance on an actual iPhone

1. Open the existing Calla Lily QR and gallery scanner. Confirm the original image on a screen still tracks without waiting for the AI model.
2. Point at the real flower, same framing, different backgrounds (wall/window) and lighting. On first load allow time for model initialization. Verify the correct artwork, animation position and recovery from brief motion.
3. Test other ceramic flowers, blank wall, hands, and unrelated objects. Require no wrong Collection unlocks; check ambiguous lookalikes.
4. Leave camera view, rotate device, reacquire, and switch to the original photo. Verify no stuck overlays, duplicate videos, camera errors or wrong artwork.
5. Test model CDN blocked/offline: planar recognition must still work. Inspect inference latency and memory on target Safari hardware. If physical recognition misses or misaligns, tune the gates from actual labeled positive/negative recordings; do not simply lower confidence thresholds.

The automated unit tests cover geometric consensus, background exclusion and ambiguous matches, not neural inference or real-world accuracy. No user recordings are committed.
