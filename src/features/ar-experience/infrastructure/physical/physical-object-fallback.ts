import * as THREE from "three";
import { PhysicalDebug } from "./physical-debug";
import { recoveryState } from "@/features/ar-experience/domain/tracking-recovery";
import { confirmsCandidate, retryCandidate, retryTrackedCrop } from "@/features/ar-experience/domain/recognition-confirmation";
import { visibleVideoRect, scanWindows, projectScanPose, stationaryMatch } from "@/features/ar-experience/domain/scan-window";
import { cachedLegacyForeground } from "@/features/artwork/presentation/lib/legacy-foreground-cache";
import { applySimilarity, fitSimilarity, solveRelativePose, solveTrackedFrontal, predictAnchorPoint, type RayPair } from "@/features/ar-experience/domain/physical-pose";
import type { ArExperienceCallbacks, ArOverlay } from "@/features/ar-experience/domain/ar-experience";
import { ThreeArOverlayScene } from "@/features/ar-experience/infrastructure/three/three-ar-overlay-scene";

const SIDE = 224;
const SEARCH_DELAY = 1200;
const SCAN_INTERVAL = 1000;
const TRACK_INTERVAL = 125;
const MAX_MATCH_AGE = 4000;
const MAX_TRACK_AGE = 5500;
type Point = { x: number; y: number };
type Rect = Point & { w: number; h: number };
type Pose = Point & { index: number; width: number; angle: number; score: number; points: Point[]; pairs: RayPair[]; referenceRect: Rect };
type Frame = { rgba: ArrayBuffer; originalRgba?: ArrayBuffer; alpha?: ArrayBuffer; rect: Rect; gray: Uint8Array; time: number };
type Target = { index: number; overlay: ArOverlay; targetImageUrl?: string };
type Reply = { id: number; ok: boolean; match?: Pose | null; error?: string; diagnostics?: unknown; kind?: string; stage?: string };
type Active = { index: number; group: THREE.Group; overlay: ThreeArOverlayScene; ready: boolean; announced: boolean };

function capture(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number, crop: Rect = { x: 0, y: 0, w: 1, h: 1 }): Frame {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !width || !height) throw new Error("Physical tracking frame unavailable");
  const sw = width * crop.w, sh = height * crop.h;
  const scale = SIDE / Math.max(sw, sh);
  const w = sw * scale, h = sh * scale;
  const x = (SIDE - w) / 2, y = (SIDE - h) / 2;
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, SIDE, SIDE);
  ctx.drawImage(source, width * crop.x, height * crop.y, sw, sh, x, y, w, h);
  const rgba = ctx.getImageData(0, 0, SIDE, SIDE).data;
  const gray = new Uint8Array(SIDE * SIDE);
  for (let i = 0; i < gray.length; i++) gray[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
  return { rgba: rgba.buffer as ArrayBuffer, rect: { x: x / SIDE, y: y / SIDE, w: w / SIDE, h: h / SIDE }, gray, time: performance.now() };
}

/** Small zero-mean patch search between camera frames. Reject ambiguous or
 * low-texture patches instead of freezing the animation at its last position. */
function follow(before: Frame, after: Frame, pose: Pose, hint?: Pose): Pose | null {
  if (Math.abs(before.rect.w - after.rect.w) > 0.01 || Math.abs(before.rect.h - after.rect.h) > 0.01) return null;
  const shifts: Array<RayPair & { original: Point }> = [];
  for (const pair of pose.pairs.slice(0, 24)) {
    const point = pair.to;
    const x = Math.round(point.x * SIDE), y = Math.round(point.y * SIDE);
    if (x < 13 || y < 13 || x >= SIDE - 13 || y >= SIDE - 13) continue;
    const predicted = hint ? predictAnchorPoint(point, pose, hint) : point;
    const offsetX = Math.round(predicted.x * SIDE) - x, offsetY = Math.round(predicted.y * SIDE) - y;
    if (Math.hypot(offsetX, offsetY) > SIDE * .25 || x+offsetX < 12 || y+offsetY < 12 || x+offsetX >= SIDE-12 || y+offsetY >= SIDE-12) continue;
    const samples: number[] = [];
    for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) samples.push(before.gray[(y + v) * SIDE + x + u]);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    if (samples.reduce((sum, value) => sum + Math.abs(value - mean), 0) / samples.length < 5) continue;
    let best = Infinity, dx = 0, dy = 0;
    const scores: Array<{ x: number; y: number; error: number }> = [];
    for (let sy = offsetY-8; sy <= offsetY+8; sy++) for (let sx = offsetX-8; sx <= offsetX+8; sx++) {
      let avg = 0, i = 0, error = 0;
      for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) avg += after.gray[(y + sy + v) * SIDE + x + sx + u];
      avg /= 49;
      for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) {
        error += Math.abs(samples[i++] - mean - after.gray[(y + sy + v) * SIDE + x + sx + u] + avg);
      }
      error /= 49;
      scores.push({ x: sx, y: sy, error });
      if (error < best) { best = error; dx = sx; dy = sy; }
    }
    const second = scores.reduce((value, p) => Math.hypot(p.x - dx, p.y - dy) > 2 ? Math.min(value, p.error) : value, Infinity);
    if (best > 13 || second - best < 1.5) continue;
    shifts.push({ from: point, to: { x: (x + dx) / SIDE, y: (y + dy) / SIDE }, original: pair.from });
  }
  if (shifts.length < 4) return null;
  // Unlike translation-only flow, preserve scale and roll while moving the phone.
  // Robust pair hypotheses reject background motion and individual bad patches.
  let consistent: typeof shifts = [];
  for (let i = 0; i < shifts.length; i++) for (let j = i + 1; j < shifts.length; j++) {
    const p = shifts[i], q = shifts[j];
    if (Math.hypot(p.from.x - q.from.x, p.from.y - q.from.y) < 0.08) continue;
    // A duplicated observation gives fitSimilarity the minimum sample size.
    const hypothesis = fitSimilarity([p, q, p]);
    if (!hypothesis) continue;
    const scale = Math.hypot(hypothesis.a, hypothesis.b);
    if (scale < 0.8 || scale > 1.25 || Math.abs(Math.atan2(hypothesis.b, hypothesis.a)) > 0.26) continue;
    const inliers = shifts.filter(s => {
      const predicted = applySimilarity(s.from, hypothesis);
      return Math.hypot(predicted.x - s.to.x, predicted.y - s.to.y) <= 3 / SIDE;
    });
    if (inliers.length > consistent.length) consistent = inliers;
  }
  if (consistent.length < 4 || consistent.length / shifts.length < 0.6) return null;
  const motion = fitSimilarity(consistent);
  if (!motion) return null;
  const scale = Math.hypot(motion.a, motion.b), roll = Math.atan2(motion.b, motion.a);
  if (scale < 0.8 || scale > 1.25 || Math.abs(roll) > 0.26) return null;
  const center = applySimilarity(pose, motion);
  return { ...pose, ...center, width: pose.width * scale, angle: pose.angle + roll,
    points: consistent.map(p => p.to), pairs: consistent.map(p => ({ from: p.original, to: p.to })) };
}

export class PhysicalObjectFallback {
  private readonly canvas = document.createElement("canvas");
  private readonly debug = new PhysicalDebug();
  private worker: Worker | null = null;
  private requestId = 0;
  private pending: { id: number; resolve: (reply: Reply) => void; reject: (error: Error) => void; timeout: number } | null = null;
  private preparing: Promise<void> | null = null;
  private failed = false;
  private enabled = false;
  private disposed = false;
  private epoch = 0;
  private resumeAt = Infinity;
  private nextScan = 0;
  private scanBusy = false;
  private searchWindow = 0;
  private trackedCropMisses = 0;
  private nextTrack = 0;
  private previous: Frame | null = null;
  private neuralAnchor: { frame: Frame; pose: Pose } | null = null;
  private locallyTracked = false;
  private pose: Pose | null = null;
  private candidate: Pose | null = null;
  private candidateAt = 0;
  private candidateFrame: Frame | null = null;
  private candidateMisses = 0;
  private confirmedAt = 0;
  private lastGoodPoseAt = 0;
  private poseHidden = false;
  private active: Active | null = null;
  private readonly history: Frame[] = [];
  private readonly segmentationAbort = new AbortController();

  constructor(private readonly video: HTMLVideoElement, private readonly renderCanvas: HTMLCanvasElement,
    private readonly scene: THREE.Scene, private readonly camera: THREE.Camera, private readonly targets: readonly Target[],
    private readonly callbacks: ArExperienceCallbacks, private readonly required = false) {
    this.debug.set("targets", targets.filter(target => target.targetImageUrl).length);
    this.canvas.width = SIDE;
    this.canvas.height = SIDE;
  }

  resume() {
    if (this.disposed || this.failed) return;
    this.enabled = true;
    this.debug.set("state", "waiting for physical scan");
    this.resumeAt = performance.now() + SEARCH_DELAY;
  }

  pause() {
    this.debug.set("state", "Tracking paused");
    this.enabled = false;
    this.epoch++;
    this.reset(false);
  }

  private clearCandidate() {
    this.candidate = null;
    this.candidateFrame = null;
    this.candidateMisses = 0;
  }

  private reset(notify: boolean) {
    const active = this.active;
    this.active = null;
    if (active) this.debug.set("overlay", "released / searching");
    this.pose = null;
    this.clearCandidate();
    this.previous = null;
    this.neuralAnchor = null;
    this.locallyTracked = false;
    this.lastGoodPoseAt = 0;
    this.trackedCropMisses = 0;
    this.poseHidden = false;
    this.history.length = 0;
    if (active) {
      active.group.removeFromParent();
      active.overlay.dispose();
      if (notify && active.announced) this.callbacks.onTargetLost(active.index);
    }
  }

  private fail(error: unknown) {
    if (this.disposed || this.failed) return;
    this.debug.finishStartup("failed");
    this.debug.set("state", "failed");
    this.debug.set("error", error instanceof Error ? error.message : String(error));
    this.failed = true;
    this.enabled = false;
    this.epoch++;
    this.reset(true);
    this.closeWorker();
    // Report fatal errors when this tracker is required by the active scanner.
    console.warn("Physical artwork recognition unavailable", error);
    if (this.required) this.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
  }

  private closeWorker() {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      window.clearTimeout(pending.timeout);
      pending.reject(new Error("Physical recognition worker stopped"));
    }
    this.worker?.terminate();
    this.worker = null;
  }

  private send(kind: "reference" | "scan", frame: Frame, index?: number): Promise<Reply> {
    if (!this.worker || this.pending || this.disposed) return Promise.reject(new Error("Physical worker unavailable"));
    const worker = this.worker;
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        this.pending = null;
        reject(new Error("Physical recognition timed out"));
      }, kind === "reference" ? 90000 : 12000);
      this.pending = { id, resolve, reject, timeout };
      const transfer = [frame.rgba];
      if (frame.alpha) transfer.push(frame.alpha);
      if (frame.originalRgba) transfer.push(frame.originalRgba);
      worker.postMessage({ id, kind, index, frame: { rgba: frame.rgba, rect: frame.rect, alpha: frame.alpha, originalRgba: frame.originalRgba } }, transfer);
    });
  }

  startupPhase(phase: string) { this.debug.startup(phase); }
  finishStartup(state: "ready" | "failed") { this.debug.finishStartup(state); }

  prepareReferences() {
    this.preparing ??= (async () => {
      this.debug.startup("reference_start");
      this.debug.set("state", "worker startup");
      const decodeReference = async (target: Target, allowLegacy: boolean): Promise<Frame | null> => {
        if (this.disposed || this.failed || !target.targetImageUrl) return null;
        try {
          const signal = this.segmentationAbort.signal;
          const maskUrl = new URL(target.targetImageUrl, window.location.origin);
          maskUrl.pathname = maskUrl.pathname.replace(/[^/]+$/, "foreground.png");
          this.debug.startup("reference_fetch");
          const [response, original] = await Promise.all([fetch(maskUrl, { signal }), fetch(target.targetImageUrl, { signal })]);
          if (!original.ok) throw new Error("Reference image unavailable");
          const originalBlob = await original.blob();
          let blob: Blob;
          if (response.ok && response.headers.get("content-type")?.includes("image/png")) {
            blob = await response.blob();
          } else if (response.status === 404 && allowLegacy) {
            this.debug.set("state", "segmenting legacy reference " + target.index);
            this.debug.startup("legacy_mask_cache");
            blob = await cachedLegacyForeground(originalBlob, signal, stage => this.debug.startup(stage));
          } else {
            throw new Error("Foreground request failed: HTTP " + response.status);
          }
          if (this.disposed || this.failed) return null;
          this.debug.startup("reference_decode");
          const url = URL.createObjectURL(blob);
          const originalUrl = URL.createObjectURL(originalBlob);
          let frame: Frame;
          try {
            const image = new Image();
            image.src = url;
            await image.decode();
            const maskCanvas = document.createElement("canvas");
            maskCanvas.width = SIDE; maskCanvas.height = SIDE;
            const ctx = maskCanvas.getContext("2d");
            if (!ctx) throw new Error("Foreground mask canvas unavailable");
            const ratio = SIDE / Math.max(image.naturalWidth, image.naturalHeight);
            const w = image.naturalWidth * ratio, h = image.naturalHeight * ratio;
            ctx.drawImage(image, (SIDE-w)/2, (SIDE-h)/2, w, h);
            const rgba = ctx.getImageData(0, 0, SIDE, SIDE).data;
            const alpha = new Uint8Array(SIDE*SIDE);
            for (let i=0; i<alpha.length; i++) alpha[i] = rgba[i*4+3];
            frame = capture(this.canvas, image, image.naturalWidth, image.naturalHeight);
            frame.alpha = alpha.buffer;
            const originalImage = new Image();
            originalImage.src = originalUrl;
            await originalImage.decode();
            const originalFrame = capture(this.canvas, originalImage, originalImage.naturalWidth, originalImage.naturalHeight);
            if (Math.abs(originalFrame.rect.w - frame.rect.w) > .005 || Math.abs(originalFrame.rect.h - frame.rect.h) > .005) {
              throw new Error("Foreground and original reference dimensions do not align");
            }
            frame.originalRgba = originalFrame.rgba;
            image.removeAttribute("src");
            originalImage.removeAttribute("src");
            maskCanvas.width = maskCanvas.height = 1;
          } finally { URL.revokeObjectURL(url); URL.revokeObjectURL(originalUrl); }
          if (this.disposed || this.failed) return null;
          this.debug.set("state", "preparing isolated reference " + target.index);

          return frame;
        } catch (error) {
          if (!this.disposed && !this.failed) this.debug.set("reference " + target.index, error instanceof Error ? error.message : String(error));
          return null;
        }
      };
      // Only primary views may need legacy SAM. Finish them before allocating
      // DINO, then decode and transfer each additional view one at a time.
      const primaryIndices = new Set<number>();
      const prepared: Array<{ index: number; frame: Frame }> = [];
      const additional: Target[] = [];
      for (const target of this.targets) {
        if (this.disposed || this.failed) return;
        if (primaryIndices.has(target.index)) { additional.push(target); continue; }
        primaryIndices.add(target.index);
        const frame = await decodeReference(target, true);
        if (frame) prepared.push({ index: target.index, frame });
      }
      if (this.disposed || this.failed) return;
      // All one-shot SAM workers have terminated before allocating DINO.
      // Give the browser an event-loop turn before allocating the next WASM runtime.
      this.debug.startup("legacy_runtime_release");
      await new Promise<void>(resolve => window.setTimeout(resolve, 350));
      if (this.disposed || this.failed) return;
      this.debug.startup("dino_worker");
      this.worker = new Worker("/ar/physical-worker.mjs", { type: "module" });
      this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (data.kind === "progress") {
          this.debug.set("worker", data.stage ?? "-");
          if (this.pending && !this.enabled && data.stage) this.debug.startup("dino_" + data.stage);
          return;
        }
        const pending = this.pending;
        if (!pending || pending.id !== data.id) return;
        window.clearTimeout(pending.timeout);
        this.pending = null;
        if (data.ok) pending.resolve(data);
        else pending.reject(new Error(data.error ?? "Physical worker failed"));
      };
      this.worker.onerror = event => this.fail(new Error(event.message || "Physical model worker failed to load"));
      let accepted = 0;
      const register = async (index: number, frame: Frame) => {
        const reply = await this.send("reference", frame, index);
        this.debug.set("reference " + index, reply.diagnostics);
        if ((reply.diagnostics as { accepted?: boolean } | undefined)?.accepted) accepted++;
      };
      for (const { index, frame } of prepared) {
        if (this.disposed || this.failed) return;
        await register(index, frame);
      }
      prepared.length = 0;
      for (const target of additional) {
        if (this.disposed || this.failed) return;
        const frame = await decodeReference(target, false);
        if (this.disposed || this.failed) return;
        if (frame) await register(target.index, frame);
      }
      if (!accepted) throw new Error("No usable foreground feature references.");
      this.debug.startup("references_ready");
    })();
    return this.preparing;
  }

  private frame() {
    return capture(this.canvas, this.video, this.video.videoWidth, this.video.videoHeight);
  }

  private async scan(epoch: number) {
    this.scanBusy = true;
    try {
      await this.prepareReferences();
      if (!this.enabled || this.epoch !== epoch || this.failed || this.disposed) return;
      const frame = this.frame();
      this.debug.set("state", "scanning");
      const visible = visibleVideoRect(this.video.getBoundingClientRect(), this.renderCanvas.getBoundingClientRect());
      const windows = scanWindows(visible);
      const crop = windows[this.searchWindow % windows.length];
      const inferenceFrame = capture(this.canvas, this.video, this.video.videoWidth, this.video.videoHeight, crop);
      this.debug.set("scan crop", { index: this.searchWindow % windows.length, ...crop });
      const { match: localMatch, diagnostics } = await this.send("scan", inferenceFrame);
      const match = localMatch ? projectScanPose(localMatch, crop, inferenceFrame.rect, frame.rect) : null;
      if (!this.enabled || this.epoch !== epoch || this.disposed || this.failed) return;
      const now = performance.now();
      this.debug.set("match", diagnostics);
      this.debug.set("frame age ms", Math.round(now - frame.time));
      if (!match || now - frame.time > MAX_MATCH_AGE) {
        const last = this.history.at(-1) ?? frame;
        const reason = (diagnostics as { reason?: string } | undefined)?.reason ?? "";
        if (!match && this.candidate && this.candidateFrame &&
            Math.abs(last.rect.w - this.candidateFrame.rect.w) < .01 &&
            Math.abs(last.rect.h - this.candidateFrame.rect.h) < .01 &&
            retryCandidate(now - this.candidateAt, this.candidateMisses,
              stationaryMatch(this.candidateFrame.gray, last.gray, SIDE, this.candidate.points), reason)) {
          this.candidateMisses++;
          this.debug.set("decision", "one stationary miss; retrying candidate crop");
          return;
        }
        this.debug.set("decision", match ? "stale inference" : "no match");
        this.clearCandidate();
        if (!match && this.active && this.pose &&
            retryTrackedCrop(now - this.lastGoodPoseAt, this.trackedCropMisses, this.poseHidden, reason)) {
          this.trackedCropMisses++;
          this.debug.set("decision", "active crop retry / " + reason);
          return;
        }
        this.trackedCropMisses = 0;
        this.searchWindow++;
        return;
      }
      // Reconcile asynchronous inference with the live frame using patch flow.
      let aligned: Pose | null = match;
      let previous = frame;
      const latest = this.history.at(-1);
      if (latest && latest.time >= frame.time &&
          Math.abs(latest.rect.w - frame.rect.w) < .01 &&
          Math.abs(latest.rect.h - frame.rect.h) < .01 &&
          stationaryMatch(frame.gray, latest.gray, SIDE, match.points)) {
        previous = latest;
        this.debug.set("alignment", "stationary textured match");
      } else {
        for (const next of this.history) {
          if (next.time <= previous.time) continue;
          if (Math.abs(next.rect.w - previous.rect.w) < .01 &&
              Math.abs(next.rect.h - previous.rect.h) < .01 &&
              stationaryMatch(previous.gray, next.gray, SIDE, aligned.points)) continue;
          aligned = follow(previous, next, aligned);
          if (!aligned) break;
          previous = next;
        }
      }
      if (!aligned) {
        const latest = this.history.at(-1);
        if (latest && latest.time >= frame.time && Math.abs(latest.rect.w - frame.rect.w) < .01 &&
            Math.abs(latest.rect.h - frame.rect.h) < .01 && stationaryMatch(frame.gray, latest.gray, SIDE, match.points)) {
          aligned = match;
          previous = latest;
          this.debug.set("alignment", "stationary textured match");
        } else {
          this.debug.set("decision", "patch flow lost during inference");
          this.clearCandidate();
          return;
        }
      }
      // Do not dispose an existing product on a single competing match.
      const confirmed = this.active?.index === aligned.index ||
        (this.candidate !== null && confirmsCandidate(this.candidate, aligned, now - this.candidateAt));
      if (!confirmed) {
        this.debug.set("decision", "waiting for second consistent match");
        this.candidate = aligned;
        this.candidateAt = now;
        this.candidateFrame = { ...previous, rgba: new ArrayBuffer(0) };
        this.candidateMisses = 0;
        return;
      }
      if (this.active && this.active.index !== aligned.index) this.reset(true);
      this.clearCandidate();
      this.debug.set("decision", "confirmed " + aligned.index);
      this.confirmedAt = now;
      this.trackedCropMisses = 0;
      this.lastGoodPoseAt = now;
      this.poseHidden = false;
      this.pose = aligned;
      this.previous = previous;
      // Keep the original neural correspondence set, before optical flow
      // potentially reduces it. Only a newly confirmed neural scan replaces it.
      this.neuralAnchor = { frame: { ...frame, rgba: new ArrayBuffer(0) }, pose: match };
      this.locallyTracked = previous !== frame;
      if (!this.active) this.activate(aligned.index);
    } catch (error) {
      this.fail(error);
    } finally {
      this.scanBusy = false;
      // No additional inference worker; accelerate only the second confirmation.
      this.nextScan = performance.now() + (this.candidate || this.trackedCropMisses || (this.active && this.poseHidden) ? 250 : SCAN_INTERVAL);
    }
  }

  private activate(index: number) {
    const target = this.targets.find(item => item.index === index);
    if (!target) return;
    const group = new THREE.Group();
    group.visible = false;
    this.scene.add(group);
    const overlay = new ThreeArOverlayScene();
    const active = { index, group, overlay, ready: false, announced: false };
    this.active = active;
    void overlay.create(target.overlay).then(object => {
      if (this.active !== active || this.disposed) { overlay.dispose(); return; }
      group.add(object);
      return overlay.startPlayback().then(() => {
        if (this.active !== active || this.disposed) return;
        active.ready = true;
        this.debug.set("overlay", "first video frame ready; awaiting valid pose");
      });
    }).catch(error => {
      this.debug.set("overlay", error instanceof Error ? error.message : "load failed");
      overlay.dispose();
      if (this.active === active) this.fail(new Error("AR animation playback failed: " + (error instanceof Error ? error.message : String(error))));
    });
  }

  update(elapsed: number) {
    if (!this.enabled || this.disposed || this.failed || document.hidden || this.video.readyState < 2) return;
    const now = performance.now();
    if (now < this.resumeAt) return;
    if (now >= this.nextTrack) {
      this.nextTrack = now + TRACK_INTERVAL;
      try {
        const current = this.frame();
        // Flow only uses grayscale, never retain full RGBA history.
        current.rgba = new ArrayBuffer(0);
        this.history.push(current);
        while (this.history.length && (now - this.history[0].time > MAX_MATCH_AGE || this.history.length > 32)) this.history.shift();
        if (this.pose && this.previous) {
          // Prefer stationary validation so a quiet camera preserves all
          // neural correspondences instead of shrinking them every 125ms.
          const stationary = Math.abs(this.previous.rect.w - current.rect.w) < .01 &&
            Math.abs(this.previous.rect.h - current.rect.h) < .01 &&
            stationaryMatch(this.previous.gray, current.gray, SIDE, this.pose.points);
          let tracked = stationary ? this.pose : follow(this.previous, current, this.pose);
          let recovered = false;
          const anchor = this.neuralAnchor;
          // Recover original features instead of repeatedly discarding them.
          // Search near the last observed pose; require fresh geometric flow
          // consensus and a reverse check on the same matched points.
          if (anchor && now - this.confirmedAt <= MAX_TRACK_AGE &&
              (!tracked || tracked.points.length < 6)) {
            const restored = follow(anchor.frame, current, anchor.pose, tracked ?? this.pose);
            if (restored && restored.points.length >= Math.max(4, (tracked?.points.length ?? 0)+1)) {
              const reverse = follow(current, anchor.frame, restored, anchor.pose);
              if (reverse && reverse.points.length >= 4 &&
                  Math.hypot(reverse.x-anchor.pose.x, reverse.y-anchor.pose.y) <= 3/SIDE &&
                  Math.abs(Math.log(reverse.width/anchor.pose.width)) <= .06 &&
                  Math.abs(reverse.angle-anchor.pose.angle) <= .06) {
                tracked = restored;
                recovered = true;
              }
            }
          }
          this.debug.set("tracking", { local: recovered ? "keyframe" : stationary ? "stationary" : tracked ? "flow" : "lost", neuralAgeMs: Math.round(now - this.confirmedAt), points: tracked?.points.length ?? 0 });
          if (tracked && now - this.confirmedAt <= MAX_TRACK_AGE) {
            this.pose = tracked;
            // Keep the stationary anchor pixels, preventing cumulative drift.
            if (!stationary || recovered) this.previous = current;
            this.locallyTracked = true;
            this.lastGoodPoseAt = now;
            this.poseHidden = false;
          } else {
            const recovery = recoveryState(now, this.lastGoodPoseAt, this.confirmedAt, MAX_TRACK_AGE);
            if (recovery === "lost") {
              this.debug.set("decision", "tracking recovery expired");
              this.reset(true);
            } else {
              this.poseHidden = recovery === "hidden";
              this.debug.set("decision", "reacquiring / " + recovery);
              // Retain the decoded video while the object is briefly lost.
              // Request a fresh neural pose without waiting the usual interval.
              this.nextScan = Math.min(this.nextScan, now);
            }
          }
        }
        // Pending recognition is confirmed by a second independent inference.
        // Do not discard it on ambiguous intermediate optical-flow patches.
      } catch (error) { this.fail(error); return; }
    }
    if (!this.scanBusy && now >= this.nextScan) void this.scan(this.epoch);
    if (this.active && this.pose && this.previous) {
      if (this.poseHidden) {
        this.active.group.visible = false;
        this.debug.set("overlay", "hidden / reacquiring");
      } else this.renderPose(this.active, this.pose, this.previous.rect);
      this.active.overlay.update(elapsed);
    }
  }

  private renderPose(active: Active, pose: Pose, rect: Rect) {
    const video = this.video.getBoundingClientRect();
    const canvas = this.renderCanvas.getBoundingClientRect();
    const hide = (reason: string) => {
      active.group.visible = false;
      this.debug.set("pose", reason);
      this.debug.set("overlay", "hidden / " + reason);
    };
    if (!video.width || !canvas.width || !canvas.height || !rect.w || !rect.h) { hide("viewport unavailable"); return; }
    const x = (video.left - canvas.left + (pose.x - rect.x) / rect.w * video.width) / canvas.width;
    const y = (video.top - canvas.top + (pose.y - rect.y) / rect.h * video.height) / canvas.height;
    const width = pose.width / rect.w * video.width / canvas.width;
    if (x < -0.1 || x > 1.1 || y < -0.1 || y > 1.1 || width < 0.06 || width > 1.6) {
      hide("outside viewport"); return;
    }
    // Fit in normalized camera-ray space rather than a fixed-depth billboard.
    // The source image width is one unit: relative depth changes as we approach.
    this.camera.updateMatrixWorld();
    const ray = (point: Point) => {
      const px = (video.left - canvas.left + (point.x - rect.x) / rect.w * video.width) / canvas.width;
      const py = (video.top - canvas.top + (point.y - rect.y) / rect.h * video.height) / canvas.height;
      const v = new THREE.Vector3(px * 2 - 1, 1 - py * 2, 0).applyMatrix4(this.camera.projectionMatrixInverse);
      return { x: v.x / -v.z, y: -v.y / -v.z };
    };
    const reference = pose.referenceRect;
    const centerX = reference.x + reference.w / 2;
    const centerY = reference.y + reference.h / 2;
    const rayPairs = pose.pairs.map(pair => ({
      from: { x: (pair.from.x - centerX) / reference.w, y: (pair.from.y - centerY) / reference.w },
      to: ray(pair.to),
    }));
    const primary = solveRelativePose(rayPairs);
    // A narrow set of surviving, independently tracked points can verify a
    // frontal prior even when it cannot solve a new perspective pose.
    const solved = primary ?? (active.announced && this.locallyTracked ?
      solveTrackedFrontal(ray(pose), ray({ x: pose.x + pose.width*Math.cos(pose.angle),
        y: pose.y + pose.width*Math.sin(pose.angle) }), rayPairs) : null);
    if (!solved) {
      hide("pose rejected");
      this.nextScan = Math.min(this.nextScan, performance.now());
      return;
    }

    // Use a stable reference unit for the relative camera pose
    // from the actual projection clipping range (not a fixed camera distance).
    const projection = this.camera.projectionMatrix.elements;
    const near = Math.abs(projection[14] / (projection[10] - 1));
    const far = Math.abs(projection[14] / (projection[10] + 1));
    const scale = Math.max(1, near * 12);
    const [tx, ty, tz] = solved.translation;
    if (!Number.isFinite(scale) || tz * scale <= near * 1.1 || (Number.isFinite(far) && tz * scale >= far * 0.95)) {
      hide("depth outside clipping range"); return;
    }
    const local = new THREE.Vector3(tx * scale, -ty * scale, -tz * scale).applyMatrix4(this.camera.matrixWorld);
    const [rx, ry, rz] = solved.right, [dx, dy, dz] = solved.down, [nx, ny, nz] = solved.normal;
    const basis = new THREE.Matrix4().makeBasis(
      new THREE.Vector3(rx, -ry, -rz), new THREE.Vector3(-dx, dy, dz), new THREE.Vector3(-nx, ny, nz),
    );
    const rotation = this.camera.getWorldQuaternion(new THREE.Quaternion())
      .multiply(new THREE.Quaternion().setFromRotationMatrix(basis));
    if (!active.group.visible) {
      active.group.position.copy(local);
      active.group.quaternion.copy(rotation);
      active.group.scale.setScalar(scale);
    } else {
      active.group.position.lerp(local, 0.24);
      active.group.quaternion.slerp(rotation, 0.24);
      active.group.scale.setScalar(scale);
    }
    active.group.visible = active.ready;
    this.debug.set("pose", primary ? solved.kind : "tracked frontal");
    this.debug.set("overlay", active.ready ? "visible / recognized" : "waiting for video");
    if (active.ready && !active.announced) {
      active.announced = true;
      this.callbacks.onTargetFound(active.index);
    }
  }

  dispose() {
    this.disposed = true;
    this.segmentationAbort.abort();
    this.pause();
    this.closeWorker();
    this.debug.dispose();
  }
}
