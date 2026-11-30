import { hasObjectAlpha } from "@/features/artwork/domain/foreground-alpha";

/** Generate a full-frame RGBA reference, preserving the original aspect
 * ratio and pixel coordinates. Used at upload and for legacy references. */
export async function segmentForeground(source: Blob, signal?: AbortSignal, options: { maxSide?: number; onProgress?: (stage: string) => void } = {}): Promise<File> {
  const url = URL.createObjectURL(source);
  let worker: Worker | undefined;
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (signal?.aborted) throw new Error("Object segmentation cancelled");
    const canvas = document.createElement("canvas");
    const factor = Math.min(1, (options.maxSide ?? 1024) / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Foreground canvas unavailable");
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // A user-supplied transparent PNG/WebP already provides the mask.
    // Preserve its actual alpha and original pixels, not a new SAM guess.
    if (!hasObjectAlpha(frame.data)) {
    worker = new Worker("/ar/segment-foreground-worker.mjs", { type: "module" });
    const alpha = await new Promise<Uint8Array>((resolve, reject) => {
      const w = worker!;
      const finish = (error: Error | null, value?: Uint8Array) => {
        window.clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        if (error) reject(error); else resolve(value!);
      };
      const abort = () => finish(new Error("Object segmentation cancelled"));
      const timeout = window.setTimeout(() => finish(new Error("Object segmentation timed out")), 120000);
      signal?.addEventListener("abort", abort, { once: true });
      w.onmessage = ({ data }) => {
        if (data.kind === "progress") { options.onProgress?.(data.stage); return; }
        if (data.ok) finish(null, new Uint8Array(data.alpha));
        else finish(new Error(data.error ?? "Object segmentation failed"));
      };
      w.onerror = event => finish(new Error(event.message || "Object segmentation worker failed"));
      const rgba = frame.data.slice().buffer as ArrayBuffer;
      w.postMessage({ width: canvas.width, height: canvas.height, rgba }, [rgba]);
    });
    if (alpha.length !== canvas.width * canvas.height) throw new Error("Invalid object mask dimensions");
    for (let i = 0; i < alpha.length; i++) frame.data[i * 4 + 3] = alpha[i];
    ctx.putImageData(frame, 0, 0);
    }
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Unable to export object mask")), "image/png"));
    if (blob.size > 6 * 1024 * 1024) throw new Error("Object reference exceeds 6 MB");
    return new File([blob], "foreground.png", { type: "image/png" });
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}
