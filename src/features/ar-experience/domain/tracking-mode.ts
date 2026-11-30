export type TrackingMode = "physical" | "planar" | "hybrid";

export function resolveTrackingMode(search: string, userAgent: string, touchPoints: number): TrackingMode {
  const requested = new URLSearchParams(search).get("tracking");
  if (requested === "physical" || requested === "planar") return requested;
  // iPadOS can identify itself as a Mac. Avoid co-resident TFJS/WebGL
  // and ONNX inference on mobile WebKit (including third-party iOS browsers).
  if (/iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && touchPoints > 1)) return "physical";
  return "hybrid";
}

export function browserTrackingMode(): TrackingMode {
  return resolveTrackingMode(window.location.search, navigator.userAgent, navigator.maxTouchPoints);
}
