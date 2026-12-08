// Pure dense-patch matching and similarity pose estimation. No browser or model dependency.
const GRID = 16;
const MIN_INLIERS = 8;
const ERROR = 0.046;

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

export function normalizedPatches(data, dimensions, rect) {
  const [batch, count, size] = dimensions;
  if (batch !== 1 || count !== GRID * GRID + 1 || !size) throw new Error("Unexpected DINO patch tensor");
  const patches = [];
  for (let i = 0; i < GRID * GRID; i++) {
    const x = (i % GRID + 0.5) / GRID;
    const y = (Math.floor(i / GRID) + 0.5) / GRID;
    if (x < rect.x || x > rect.x + rect.w || y < rect.y || y > rect.y + rect.h) continue;
    const vector = Float32Array.from(data.subarray((i + 1) * size, (i + 2) * size));
    const norm = Math.sqrt(dot(vector, vector));
    if (!Number.isFinite(norm) || norm < 1e-8) continue;
    for (let j = 0; j < size; j++) vector[j] /= norm;
    patches.push({ x, y, vector });
  }
  return patches;
}

// Model multiple background appearances independently: a wall and a tabletop
// can be very different. A single averaged border descriptor treats both as
// foreground. Require several similar border samples to reject a patch; one
// accidental border sample of the object must not erase the whole subject.
export function foregroundPatches(patches, rect, diagnostics = {}) {
  const border = patches.filter(p => Math.min(
    (p.x - rect.x) / rect.w, (rect.x + rect.w - p.x) / rect.w,
    (p.y - rect.y) / rect.h, (rect.y + rect.h - p.y) / rect.h,
  ) < 0.13);
  diagnostics.borderPatches = border.length;
  if (border.length < 4) return [];
  const inner = patches.filter(p => !border.includes(p));
  const ranked = inner.map(p => {
    let first = -1, second = -1, third = -1;
    for (const background of border) {
      const s = dot(p.vector, background.vector);
      if (s > first) { third = second; second = first; first = s; }
      else if (s > second) { third = second; second = s; }
      else if (s > third) third = s;
    }
    return { ...p, contrast: 1 - third };
  }).filter(p => p.contrast > 0.12);
  diagnostics.backgroundRejected = inner.length - ranked.length;
  // Round-robin spatial cells, so a highly textured single region cannot use
  // the entire descriptor budget. Preserve the original image coordinates.
  const cells = Array.from({ length: 16 }, () => []);
  for (const p of ranked.sort((a, b) => b.contrast - a.contrast)) {
    const x = Math.min(3, Math.max(0, Math.floor((p.x - rect.x) / rect.w * 4)));
    const y = Math.min(3, Math.max(0, Math.floor((p.y - rect.y) / rect.h * 4)));
    cells[y * 4 + x].push(p);
  }
  const result = [];
  for (let i = 0; result.length < 96; i++) {
    let found = false;
    for (const cell of cells) {
      if (cell[i] && result.length < 96) { result.push(cell[i]); found = true; }
    }
    if (!found) break;
  }
  diagnostics.foregroundPatches = result.length;
  return result;
}

function poseFromPair(p, q) {
  const dx = q.from.x - p.from.x, dy = q.from.y - p.from.y;
  const ux = q.to.x - p.to.x, uy = q.to.y - p.to.y;
  const d = dx * dx + dy * dy;
  if (d < 0.025) return null;
  const a = (ux * dx + uy * dy) / d;
  const b = (uy * dx - ux * dy) / d;
  const scale = Math.hypot(a, b);
  if (scale < 0.35 || scale > 2.6 || Math.abs(Math.atan2(b, a)) > Math.PI / 3) return null;
  return { a, b, tx: p.to.x - a * p.from.x + b * p.from.y, ty: p.to.y - b * p.from.x - a * p.from.y };
}

function residual(p, model) {
  return Math.hypot(model.a * p.from.x - model.b * p.from.y + model.tx - p.to.x,
    model.b * p.from.x + model.a * p.from.y + model.ty - p.to.y);
}

function refine(points) {
  const center = key => ({ x: points.reduce((s, p) => s + p[key].x, 0) / points.length,
    y: points.reduce((s, p) => s + p[key].y, 0) / points.length });
  const f = center("from"), t = center("to");
  let d = 0, aa = 0, bb = 0;
  for (const p of points) {
    const x = p.from.x - f.x, y = p.from.y - f.y;
    const u = p.to.x - t.x, v = p.to.y - t.y;
    d += x * x + y * y; aa += x * u + y * v; bb += x * v - y * u;
  }
  if (d < 1e-8) return null;
  const a = aa / d, b = bb / d;
  return { a, b, tx: t.x - a * f.x + b * f.y, ty: t.y - b * f.x - a * f.y };
}

// Coverage must be measured against the available foreground features, not
// the photograph's empty margins. Preserve a two-grid-step spatial floor
// and the original reference rectangle for the AR pose and overlay.
function foregroundCoverage(patches, rect) {
  if (!patches || patches.length < MIN_INLIERS) return rect;
  const xs = patches.map(p => p.x), ys = patches.map(p => p.y);
  return {
    w: Math.min(rect.w, Math.max(0, Math.max(...xs) - Math.min(...xs)) + 1 / GRID),
    h: Math.min(rect.h, Math.max(0, Math.max(...ys) - Math.min(...ys)) + 1 / GRID),
  };
}

export function fitPhysicalPose(pairs, rect, stats = {}, foreground) {
  stats.pairs = pairs.length;
  const reject = reason => { stats.reason = reason; return null; };
  if (pairs.length < MIN_INLIERS) return reject("too_few_pairs");
  let best = [];
  for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
    const model = poseFromPair(pairs[i], pairs[j]);
    if (!model) continue;
    const inliers = pairs.filter(p => residual(p, model) < ERROR);
    if (inliers.length > best.length) best = inliers;
  }
  stats.inliers = best.length;
  if (best.length < MIN_INLIERS || best.length / pairs.length < 0.55) return reject("geometry_consensus");
  const model = refine(best);
  if (!model) return reject("degenerate_pose");
  best = best.filter(p => residual(p, model) < ERROR);
  stats.inliers = best.length;
  if (best.length < MIN_INLIERS || best.length / pairs.length < 0.55) return reject("refined_consensus");
  const xs = best.map(p => p.from.x), ys = best.map(p => p.from.y);
  // Reject a single isolated patch or a thin horizontal strip. Only use
  // foreground-relative coverage for masked object correspondences.
  const coverage = foregroundCoverage(foreground, rect);
  const minW = Math.min(rect.w * .20, Math.max(2 / GRID - 1e-6, coverage.w * .20));
  const minH = Math.min(rect.h * .28, Math.max(2 / GRID - 1e-6, coverage.h * .28));
  const spanW = Math.max(...xs) - Math.min(...xs);
  const spanH = Math.max(...ys) - Math.min(...ys);
  stats.coverage = { spanW, spanH, minW, minH };
  if (spanW < minW || spanH < minH) return reject("coverage");
  // If relaxing the image-relative requirement, insist on actual 2D
  // support instead of accepting a line of repeated label features.
  if (foreground && (spanW < rect.w * .20 || spanH < rect.h * .28)) {
    const mx = xs.reduce((s,x)=>s+x,0)/xs.length;
    const my = ys.reduce((s,y)=>s+y,0)/ys.length;
    let xx=0, yy=0, xy=0;
    for (const p of best) {
      const x=(p.from.x-mx)/spanW, y=(p.from.y-my)/spanH;
      xx+=x*x; yy+=y*y; xy+=x*y;
    }
    if (xx*yy-xy*xy < .05*xx*yy) return reject("foreground_collinear");
  }
  const scale = Math.hypot(model.a, model.b);
  const angle = Math.atan2(model.b, model.a);
  if (scale < 0.35 || scale > 2.6 || Math.abs(angle) > Math.PI / 3) return reject("scale_or_roll");
  const x = rect.x + rect.w / 2, y = rect.y + rect.h / 2;
  const center = { x: model.a * x - model.b * y + model.tx, y: model.b * x + model.a * y + model.ty };
  if (center.x < 0 || center.x > 1 || center.y < 0 || center.y > 1) return reject("center_outside_frame");
  const score = best.reduce((sum, p) => sum + p.score, 0) / best.length;
  stats.reason = "matched";
  stats.score = score * Math.min(1, best.length / 16);
  return { ...center, width: rect.w * scale, angle, score: score * Math.min(1, best.length / 16),
    referenceRect: rect, points: best.map(p => p.to),
    pairs: best.map(p => ({ from: { x: p.from.x, y: p.from.y }, to: p.to })) };
}

export function matchPhysicalReference(reference, frame, stats = {}, scene = false) {
  const refs = reference.patches;
  const pairs = [];
  stats.referencePatches = refs.length;
  stats.framePatches = frame.length;
  stats.pairs = 0;
  stats.inliers = 0;
  if (refs.length < MIN_INLIERS || frame.length < MIN_INLIERS) { stats.reason = "too_few_patches"; return null; }
  const similarity = refs.map(r => frame.map(f => Math.max(dot(r.vector, f.vector),
    r.contextVector ? dot(r.contextVector, f.vector) : -1)));
  const reverse = frame.map((_, j) => similarity.reduce((best, row, i) => row[j] > similarity[best][j] ? i : best, 0));
  for (let i = 0; i < refs.length; i++) {
    const row = similarity[i];
    const j = row.reduce((best, value, index) => value > row[best] ? index : best, 0);
    if (reverse[j] !== i || row[j] < 0.65) continue;
    const second = row.reduce((best, value, index) => Math.hypot(frame[index].x - frame[j].x, frame[index].y - frame[j].y) > 0.10 ? Math.max(best, value) : best, -1);
    if (row[j] - second < 0.025) continue;
    pairs.push({ from: refs[i], to: { x: frame[j].x, y: frame[j].y }, score: row[j] });
  }
  stats.bestCosine = Math.max(...similarity.map(row => Math.max(...row)));
  if (!scene) return fitPhysicalPose(pairs, reference.rect, stats, reference.patches);
  // Full-image context is only a second matching strategy, never an
  // independent background target. Bound geometry work and require an
  // internally consistent set of object points even on a printed image.
  const ranked = pairs.sort((a,b) => Number(Boolean(b.from.foreground)) - Number(Boolean(a.from.foreground)) || b.score - a.score).slice(0, 96);
  if (ranked.length < 12) { stats.reason = "too_few_scene_pairs"; return null; }
  const scenePose = fitPhysicalPose(ranked, reference.rect, stats);
  if (!scenePose || scenePose.score < .65 || scenePose.pairs.length < 12) { stats.reason = "scene_geometry"; return null; }
  const accepted = new Set(scenePose.pairs.map(p => p.from.x + ":" + p.from.y));
  const objectPairs = ranked.filter(p => p.from.foreground && accepted.has(p.from.x + ":" + p.from.y));
  stats.objectInliers = objectPairs.length;
  const foregroundPose = fitPhysicalPose(objectPairs, reference.rect, {}, refs.filter(p => p.foreground));
  if (!foregroundPose) { stats.reason = "scene_without_object_support"; return null; }
  stats.reason = "photo_with_object_support";
  return foregroundPose;
}

export function choosePhysicalMatch(references, frame, diagnostics = {}) {
  diagnostics.references = [];
  const matches = references.map(ref => {
    const stats = { index: ref.index };
    const object = matchPhysicalReference(ref, frame, stats);
    let match = object;
    let strategy = "object";
    if ((!object || object.score < .43) && ref.scenePatches?.length) {
      const photoStats = {};
      stats.photo = photoStats;
      const photo = matchPhysicalReference({ ...ref, patches: ref.scenePatches }, frame, photoStats, true);
      if (photo && (!object || photo.score > object.score)) { match = photo; strategy = "photo"; }
    }
    stats.strategy = strategy;
    diagnostics.references.push(stats);
    return match && { ...match, index: ref.index, strategy };
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  diagnostics.bestScore = matches[0]?.score ?? 0;
  if (!matches.length || matches[0].score < 0.43) { diagnostics.reason = matches.length ? "low_score" : "no_geometric_match"; return null; }
  // Never choose a product where two catalog entries match almost equally.
  const competingProduct = matches.find(match => match.index !== matches[0].index);
  if (competingProduct && matches[0].score - competingProduct.score < 0.075) { diagnostics.reason = "ambiguous_catalog"; return null; }
  diagnostics.reason = "matched";
  return matches[0];
}
