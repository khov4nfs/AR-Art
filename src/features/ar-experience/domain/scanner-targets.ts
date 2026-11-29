import type { PublishedArtwork } from "@/features/artwork/domain/artwork";

/** Keep phone tracking bounded and avoid competing identical image targets. */
export const UNIVERSAL_SCANNER_MAX_TARGETS = 6;
export const MAX_PHYSICAL_REFERENCES = 2;
export const MAX_SCANNER_IMAGES = 12;

/** Preserve every primary index first; allocate optional views fairly and never exceed the mobile budget. */
export function buildScannerReferences<T extends { targetImageUrl: string; referenceImageUrls?: readonly string[] }>(artworks: readonly T[], maxImages = MAX_SCANNER_IMAGES) {
  const references = artworks.map((artwork) => ({ artwork, url: artwork.targetImageUrl }));
  const seen = new Set(references.map((reference) => reference.url));
  for (let view = 0; view < MAX_PHYSICAL_REFERENCES; view++) {
    for (const artwork of artworks) {
      const url = artwork.referenceImageUrls?.[view];
      if (!url || seen.has(url) || references.length >= maxImages) continue;
      references.push({ artwork, url });
      seen.add(url);
    }
  }
  return references;
}

export function physicalReferenceUrls(artwork: Pick<PublishedArtwork, "arConfig" | "arAssetUrls">): string[] {
  return (artwork.arConfig.referenceImagePaths ?? []).slice(0, MAX_PHYSICAL_REFERENCES)
    .map((path) => artwork.arAssetUrls[path]).filter((url): url is string => Boolean(url));
}

export function selectScannerArtworks<T extends Pick<
  PublishedArtwork,
  "id" | "status" | "targetImagePath" | "targetImageUrl" | "targetFileUrl"
>>(artworks: readonly T[], limit = UNIVERSAL_SCANNER_MAX_TARGETS): T[] {
  const unique = new Set<string>();
  return artworks.filter((artwork) => {
    if (unique.size >= limit || artwork.status !== "published") return false;
    if (!artwork.targetImagePath || !artwork.targetImageUrl || !artwork.targetFileUrl) return false;
    if (unique.has(artwork.targetImagePath)) return false;
    unique.add(artwork.targetImagePath);
    return true;
  });
}
