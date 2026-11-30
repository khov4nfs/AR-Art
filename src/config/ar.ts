const overlayVideoUrl = process.env.NEXT_PUBLIC_AR_OVERLAY_VIDEO_URL?.trim();
const targetImageUrl =
  process.env.NEXT_PUBLIC_AR_TARGET_IMAGE_URL ??
  "/images/everie/classic-rum-pink.webp";

export const arConfig = {
  targetImageUrl,
  targetIndex: 0,
  overlay: overlayVideoUrl
    ? {
        kind: "motion-extract" as const,
        videoUrl: overlayVideoUrl,
        targetImageUrl,
        targetAspectRatio: Number(process.env.NEXT_PUBLIC_AR_TARGET_ASPECT_RATIO ?? 1.8116),
        thresholdLow: 0.08,
        thresholdHigh: 0.18,
      }
    : { kind: "procedural" as const },
} as const;
