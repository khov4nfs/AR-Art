import type { VideoBackground } from "@/features/artwork/domain/video-background";
import {
  AR_VIDEO_CHUNK_SIZE,
  conversionChunkCount,
  validateOriginalVideo,
} from "@/features/artwork/domain/original-video";

// The EVERIE signed session is transmitted by the browser as an HttpOnly cookie.
type AuthHeaders = Record<string, string>;

type ConversionStage = "init" | "chunk" | "finish";

async function messageFromResponse(response: Response, stage: ConversionStage): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return typeof body.error === "string" && body.error ? body.error : `Video conversion request failed (${stage}, HTTP ${response.status}).`;
  } catch {
    return `Video conversion request failed (${stage}, HTTP ${response.status}).`;
  }
}

async function request(stage: ConversionStage, url: string, options: RequestInit, onWait?: () => void) {
  const deadline = Date.now() + (stage === "finish" ? 180_000 : 15_000);
  for (;;) {
    let response: Response;
    try { response = await fetch(url, options); }
    catch { throw new Error(`Video conversion request failed (${stage}, network).`); }
    if (response.ok) return response;
    const message = await messageFromResponse(response, stage);
    // Retry only explicit pre-operation contention, never an ambiguous network
    // failure or a chunk write that may already have succeeded.
    const busy = response.status === 429 && (
      (stage === "init" && message === "Video converter is busy. Please try again shortly.") ||
      (stage === "finish" && message === "Another video is being converted. Please try again shortly.")
    );
    if (!busy || Date.now() + 2000 > deadline) throw new Error(message);
    onWait?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 2000));
  }
}

/** Upload as 8 MB authenticated chunks so 166–215 MB MOV files pass Cloudflare. */
export async function convertVideoForAr(
  original: File,
  authHeaders: AuthHeaders,
  onProgress: (message: string) => void,
  background: VideoBackground = "auto",
): Promise<File> {
  if (/\.alpha\.mp4$/i.test(original.name)) throw new Error("Packed AR MP4 must be 6 MB or smaller. Select the original source to convert again.");
  const validationError = validateOriginalVideo(original);
  if (validationError) throw new Error(validationError);

  const init = await request("init", "/api/videos/convert?stage=init", {
    method: "POST",
    headers: { ...authHeaders, "content-type": "application/json" },
    body: JSON.stringify({ size: original.size, background }),
  });

  const session = (await init.json()) as { id: string; chunkSize: number };
  if (!session.id || session.chunkSize !== AR_VIDEO_CHUNK_SIZE) {
    throw new Error("Video conversion session is invalid.");
  }

  try {
    const chunks = conversionChunkCount(original.size);
    for (let index = 0; index < chunks; index += 1) {
      onProgress(`Uploading original video (${index + 1}/${chunks})…`);
      const start = index * AR_VIDEO_CHUNK_SIZE;
      const slice = original.slice(start, Math.min(start + AR_VIDEO_CHUNK_SIZE, original.size));
      await request("chunk",
        `/api/videos/convert?stage=chunk&id=${encodeURIComponent(session.id)}&index=${index}`,
        {
          method: "POST",
          headers: { ...authHeaders, "content-type": "application/octet-stream" },
          body: slice,
        },
      );
    }

    onProgress("Converting your video to transparent AR MP4…");
    const completed = await request("finish",
      `/api/videos/convert?stage=finish&id=${encodeURIComponent(session.id)}`,
      { method: "POST", headers: authHeaders },
      () => onProgress("Converting your video to transparent AR MP4…"),
    );
    const blob = await completed.blob();
    if (!blob.size || blob.size > 6 * 1024 * 1024) {
      throw new Error("Converted video exceeds the 6 MB AR limit.");
    }
    const baseName = original.name.replace(/\.[^/.]+$/, "");
    return new File([blob], `${baseName}.alpha.mp4`, { type: "video/mp4" });
  } catch (error) {
    await fetch(
      `/api/videos/convert?stage=cancel&id=${encodeURIComponent(session.id)}`,
      { method: "POST", headers: authHeaders, signal: AbortSignal.timeout(5000) },
    ).catch(() => {});
    throw error;
  }
}