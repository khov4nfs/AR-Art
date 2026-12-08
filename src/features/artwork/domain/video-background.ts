/** Pack the source RGB and its existing alpha without altering the background.
 * An opaque input remains opaque; the author prepares transparency externally. */
export function packedAlphaFilter(): string {
  return "[0:v]scale=w='min(iw,960)':h='min(ih,1920)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,split=2[clr][trans];[clr]format=yuv420p[c];[trans]alphaextract,format=yuv420p[a];[c][a]hstack=inputs=2,format=yuv420p[v]";
}
