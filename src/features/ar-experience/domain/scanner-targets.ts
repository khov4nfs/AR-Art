import type { PublishedArtwork } from "@/features/artwork/domain/artwork";

/** Keep phone tracking bounded and avoid competing identical image targets. */
export const UNIVERSAL_SCANNER_MAX_TARGETS = 6;

export function selectScannerArtworks<T extends Pick<
  PublishedArtwork,
  "id" | "status" | "targetImagePath" | "targetImageUrl" | "targetFileUrl"
>>(artworks: readonly T[], limit = UNIVERSAL_SCANNER_MAX_TARGETS): T[] {
  const unique = new Set<string>();
  return artworks.filter((artwork) => {
    if (unique.size >= limit || artwork.status !== "published") return false;
    if (!artwork.targetImagePath || !artwork.targetImageUrl) return false;
    if (unique.has(artwork.targetImagePath)) return false;
    unique.add(artwork.targetImagePath);
    return true;
  });
}

/** Keep one primary view per product before filling remaining slots with extra angles. */
export function selectScannerReferences<T extends { targetImageUrl?: string; additionalTargetImageUrls?: readonly string[] }>(
  artworks: readonly T[], limit = UNIVERSAL_SCANNER_MAX_TARGETS,
): Array<{ artwork: T; index: number; targetImageUrl: string }> {
  const result: Array<{ artwork: T; index: number; targetImageUrl: string }> = [];
  const seen = new Set<string>();
  const groups = artworks.map(artwork => [artwork.targetImageUrl, ...(artwork.additionalTargetImageUrls ?? [])]);
  for (let view = 0; view < Math.max(0, ...groups.map(group => group.length)); view++) {
    for (let index = 0; index < artworks.length && result.length < limit; index++) {
      const url = groups[index][view];
      if (!url || seen.has(url)) continue;
      seen.add(url);
      result.push({ artwork: artworks[index], index, targetImageUrl: url });
    }
    if (result.length >= limit) break;
  }
  return result;
}
