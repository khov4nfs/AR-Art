/** Reuse a supplied transparent image only if it has substantial visible
 * and transparent regions. Do not send an already isolated object to SAM. */
export function hasObjectAlpha(rgba: Uint8ClampedArray): boolean {
  if (!rgba.length || rgba.length % 4) return false;
  let transparent = 0, visible = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] <= 32) transparent++;
    if (rgba[i] >= 192) visible++;
  }
  const count = rgba.length / 4;
  return transparent / count >= 0.08 && visible / count >= 0.015;
}
