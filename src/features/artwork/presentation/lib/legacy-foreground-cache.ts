import { segmentForeground } from "./segment-foreground";

// Only for legacy products that have no persisted foreground.png. The source
// bytes and segmentation schema determine the key; never cache camera frames.
const CACHE = "everie-ar-legacy-foreground-v2-512-sam-5850ab45";
const LIMIT = 6;
export async function cachedLegacyForeground(source: Blob, signal: AbortSignal, onProgress?: (stage: string) => void): Promise<Blob> {
  let cache: Cache | undefined;
  let key: string | undefined;
  try {
    if ("caches" in globalThis && crypto.subtle) {
      const hash = await crypto.subtle.digest("SHA-256", await source.arrayBuffer());
      key = new URL("/ar/reference-cache/" + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join(""), location.origin).href;
      cache = await caches.open(CACHE);
      const hit = await cache.match(key);
      if (hit) {
        const blob = await hit.blob();
        if (blob.type === "image/png" && blob.size > 0 && blob.size <= 6 * 1024 * 1024 && !signal.aborted) return blob;
        await cache.delete(key);
      }
    }
  } catch { /* cache is optional */ }
  if (signal.aborted) throw new Error("Object segmentation cancelled");
  // Scanner only needs a 224px mask; limit legacy postprocessed masks
  // to 512px. New uploads retain their original 1024px quality.
  const result = await segmentForeground(source, signal, { maxSide: 512, onProgress });
  if (cache && key && !signal.aborted) {
    try {
      await cache.put(key, new Response(result, {headers: {"Content-Type":"image/png"}}));
      const keys = await cache.keys();
      for (const old of keys.slice(0, Math.max(0, keys.length - LIMIT))) {
        if (old.url !== key) await cache.delete(old);
      }
    } catch { /* keep the newly generated foreground even without storage */ }
  }
  return result;
}
