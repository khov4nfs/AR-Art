// Select central SAM candidates, excluding scene-sized masks and specks.
export function selectCentralMask(data, width, height, scores = []) {
  const count = width * height;
  if (!count || !data.length || data.length % count) throw new Error("Invalid segmentation tensor");
  let best = null, bestScore = -Infinity;
  for (let k = 0; k < data.length / count; k++) {
    let area = 0, center = 0, edge = 0, edgeTotal = 0;
    const mask = new Uint8Array(count);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const border = x < width * .04 || x >= width * .96 || y < height * .04 || y >= height * .96;
      if (border) edgeTotal++;
      if (Number(data[k * count + i]) <= 0) continue;
      mask[i] = 255;
      area++;
      if (x > width * .15 && x < width * .85 && y > height * .15 && y < height * .94) center++;
      if (border) edge++;
    }
    const fraction = area / count;
    if (fraction < .015 || fraction > .82 || center / area < .55 || edge / edgeTotal > .30) continue;
    const quality = Number(scores[k] ?? .5);
    const rank = quality + .3 * Math.min(fraction / .25, 1) - .5 * edge / edgeTotal;
    if (rank > bestScore) { best = mask; bestScore = rank; }
  }
  if (!best) throw new Error("No reliable central object mask");
  return best;
}

// Select by alpha coverage, never by background descriptor similarity.
export function maskedPatches(patches, alpha, side, diagnostics = {}) {
  if (alpha.length !== side * side) throw new Error("Invalid reference mask");
  const radius = Math.max(1, Math.round(side / 32));
  const selected = patches.filter(p => {
    const cx = Math.floor(p.x * side), cy = Math.floor(p.y * side);
    let sum = 0, count = 0;
    for (let y = Math.max(0, cy - radius); y < Math.min(side, cy + radius); y++)
      for (let x = Math.max(0, cx - radius); x < Math.min(side, cx + radius); x++) {
        sum += alpha[y * side + x] / 255; count++;
      }
    return count > 0 && sum / count >= .25;
  });
  diagnostics.maskPatches = selected.length;
  return selected;
}
