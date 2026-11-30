type Point = { x: number; y: number };
export type ScanRect = Point & { w: number; h: number };
type Bounds = { left: number; top: number; width: number; height: number };
const FULL: ScanRect = { x: 0, y: 0, w: 1, h: 1 };
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** Source-video coordinates, not screen coordinates. With cover layout,
 * some sensor pixels are outside the visible portrait viewport. */
export function visibleVideoRect(video: Bounds, canvas: Bounds): ScanRect {
  if (!(video.width > 0 && video.height > 0 && canvas.width > 0 && canvas.height > 0)) return FULL;
  const x = clamp((canvas.left - video.left) / video.width);
  const y = clamp((canvas.top - video.top) / video.height);
  const right = clamp((canvas.left + canvas.width - video.left) / video.width);
  const bottom = clamp((canvas.top + canvas.height - video.top) / video.height);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : FULL;
}

export function scanWindows(visible: ScanRect): ScanRect[] {
  const centered = (scale: number): ScanRect => ({
    x: visible.x + visible.w * (1 - scale) / 2,
    y: visible.y + visible.h * (1 - scale) / 2,
    w: visible.w * scale, h: visible.h * scale,
  });
  // A single model inference per iteration; no additional workers.
  return [centered(.72), visible, centered(.88), FULL];
}

export function projectScanPoint(point: Point, crop: ScanRect, input: ScanRect, full: ScanRect): Point {
  return {
    x: full.x + (crop.x + (point.x - input.x) / input.w * crop.w) * full.w,
    y: full.y + (crop.y + (point.y - input.y) / input.h * crop.h) * full.h,
  };
}

export function projectScanPose<T extends Point & { width: number; points: Point[]; pairs: Array<{from: Point; to: Point}> }>(
  pose: T, crop: ScanRect, input: ScanRect, full: ScanRect,
): T {
  const project = (p: Point) => projectScanPoint(p, crop, input, full);
  return { ...pose, ...project(pose), width: pose.width * crop.w * full.w / input.w,
    points: pose.points.map(project),
    pairs: pose.pairs.map(p => ({ from: p.from, to: project(p.to) })) };
}

/** Conservative stationary check for ambiguous optical flow. Only accept
 * well-textured neighborhoods that remain almost unchanged at matched
 * coordinates; do not extrapolate across a moved or missing object. */
export function stationaryMatch(before: Uint8Array, after: Uint8Array, side: number, points: Point[]): boolean {
  if (before.length !== side * side || after.length !== before.length) return false;
  let textured = 0, stable = 0;
  for (const point of points.slice(0, 24)) {
    const x = Math.round(point.x * side), y = Math.round(point.y * side);
    if (x < 3 || y < 3 || x >= side - 3 || y >= side - 3) continue;
    let low = 255, high = 0, delta = 0;
    for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) {
      const i = (y+v)*side+x+u;
      low = Math.min(low, before[i]); high = Math.max(high, before[i]);
      delta += Math.abs(before[i] - after[i]);
    }
    if (high - low < 24) continue;
    textured++;
    if (delta / 49 <= 7) stable++;
  }
  return textured >= 4 && stable >= Math.ceil(textured * .8);
}
