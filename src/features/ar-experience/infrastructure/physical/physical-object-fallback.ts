import * as THREE from "three";
import type { ArExperienceCallbacks, ArOverlay } from "@/features/ar-experience/domain/ar-experience";
import { ThreeArOverlayScene } from "@/features/ar-experience/infrastructure/three/three-ar-overlay-scene";

const SIDE = 224;
const SEARCH_DELAY = 1200;
const SCAN_INTERVAL = 650;
const TRACK_INTERVAL = 100;
const MAX_MATCH_AGE = 2500;
const MAX_TRACK_AGE = 3500;
type Point = { x: number; y: number };
type Rect = Point & { w: number; h: number };
type Pose = Point & { index: number; width: number; angle: number; score: number; points: Point[] };
type Frame = { rgba: ArrayBuffer; rect: Rect; gray: Uint8Array; time: number };
type Target = { index: number; overlay: ArOverlay; targetImageUrl?: string };
type Reply = { id: number; ok: boolean; match?: Pose | null; error?: string };
type Active = { index: number; group: THREE.Group; overlay: ThreeArOverlayScene; ready: boolean };

function capture(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number): Frame {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !width || !height) throw new Error("Physical tracking frame unavailable");
  const scale = SIDE / Math.max(width, height);
  const w = width * scale, h = height * scale;
  const x = (SIDE - w) / 2, y = (SIDE - h) / 2;
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, SIDE, SIDE);
  ctx.drawImage(source, x, y, w, h);
  const rgba = ctx.getImageData(0, 0, SIDE, SIDE).data;
  const gray = new Uint8Array(SIDE * SIDE);
  for (let i = 0; i < gray.length; i++) gray[i] = Math.round(0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2]);
  return { rgba: rgba.buffer as ArrayBuffer, rect: { x: x / SIDE, y: y / SIDE, w: w / SIDE, h: h / SIDE }, gray, time: performance.now() };
}

/** Small zero-mean patch search between camera frames. Reject ambiguous or
 * low-texture patches instead of freezing the animation at its last position. */
function follow(before: Frame, after: Frame, pose: Pose): Pose | null {
  if (Math.abs(before.rect.w - after.rect.w) > 0.01 || Math.abs(before.rect.h - after.rect.h) > 0.01) return null;
  const shifts: Array<{ dx: number; dy: number; point: Point }> = [];
  for (const point of pose.points.slice(0, 24)) {
    const x = Math.round(point.x * SIDE), y = Math.round(point.y * SIDE);
    if (x < 13 || y < 13 || x >= SIDE - 13 || y >= SIDE - 13) continue;
    const samples: number[] = [];
    for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) samples.push(before.gray[(y + v) * SIDE + x + u]);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    if (samples.reduce((sum, value) => sum + Math.abs(value - mean), 0) / samples.length < 5) continue;
    let best = Infinity, dx = 0, dy = 0;
    const scores: Array<{ x: number; y: number; error: number }> = [];
    for (let sy = -8; sy <= 8; sy++) for (let sx = -8; sx <= 8; sx++) {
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
    shifts.push({ dx, dy, point: { x: (x + dx) / SIDE, y: (y + dy) / SIDE } });
  }
  if (shifts.length < 4) return null;
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const dx = median(shifts.map(p => p.dx)), dy = median(shifts.map(p => p.dy));
  const consistent = shifts.filter(p => Math.hypot(p.dx - dx, p.dy - dy) <= 3);
  if (consistent.length < 4 || consistent.length / shifts.length < 0.6) return null;
  return { ...pose, x: pose.x + dx / SIDE, y: pose.y + dy / SIDE, points: consistent.map(p => p.point) };
}

export class PhysicalObjectFallback {
  private readonly canvas = document.createElement("canvas");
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
  private nextTrack = 0;
  private previous: Frame | null = null;
  private pose: Pose | null = null;
  private candidate: Pose | null = null;
  private candidateAt = 0;
  private confirmedAt = 0;
  private active: Active | null = null;
  private readonly history: Frame[] = [];

  constructor(private readonly video: HTMLVideoElement, private readonly renderCanvas: HTMLCanvasElement,
    private readonly scene: THREE.Scene, private readonly camera: THREE.Camera, private readonly targets: readonly Target[],
    private readonly callbacks: ArExperienceCallbacks) {
    this.canvas.width = SIDE;
    this.canvas.height = SIDE;
  }

  resume() {
    if (this.disposed || this.failed) return;
    this.enabled = true;
    this.resumeAt = performance.now() + SEARCH_DELAY;
  }

  pause() {
    this.enabled = false;
    this.epoch++;
    this.reset(false);
  }

  private reset(notify: boolean) {
    const active = this.active;
    this.active = null;
    this.pose = null;
    this.candidate = null;
    this.previous = null;
    this.history.length = 0;
    if (active) {
      active.group.removeFromParent();
      active.overlay.dispose();
      if (notify) this.callbacks.onTargetLost(active.index);
    }
  }

  private fail(error: unknown) {
    if (this.disposed || this.failed) return;
    this.failed = true;
    this.enabled = false;
    this.epoch++;
    this.reset(true);
    this.closeWorker();
    // The existing MindAR path is intentionally not stopped or marked as error.
    console.warn("Optional physical artwork recognition unavailable", error);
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
      worker.postMessage({ id, kind, index, frame: { rgba: frame.rgba, rect: frame.rect } }, [frame.rgba]);
    });
  }

  private prepare() {
    this.preparing ??= (async () => {
      this.worker = new Worker("/ar/physical-worker.mjs", { type: "module" });
      this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        const pending = this.pending;
        if (!pending || pending.id !== data.id) return;
        window.clearTimeout(pending.timeout);
        this.pending = null;
        if (data.ok) pending.resolve(data);
        else pending.reject(new Error(data.error ?? "Physical worker failed"));
      };
      this.worker.onerror = () => this.fail(new Error("Physical model worker failed to load"));
      for (const target of this.targets.slice(0, 6)) {
        if (this.disposed || this.failed) return;
        if (!target.targetImageUrl) continue;
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.src = target.targetImageUrl;
        try { await image.decode(); } catch { continue; }
        if (this.disposed || this.failed) return;
        const frame = capture(this.canvas, image, image.naturalWidth, image.naturalHeight);
        await this.send("reference", frame, target.index);
      }
    })();
    return this.preparing;
  }

  private frame() {
    return capture(this.canvas, this.video, this.video.videoWidth, this.video.videoHeight);
  }

  private async scan(epoch: number) {
    this.scanBusy = true;
    try {
      await this.prepare();
      if (!this.enabled || this.epoch !== epoch || this.failed || this.disposed) return;
      const frame = this.frame();
      const { match } = await this.send("scan", frame);
      if (!this.enabled || this.epoch !== epoch || this.disposed || this.failed) return;
      const now = performance.now();
      if (!match || now - frame.time > MAX_MATCH_AGE) {
        this.candidate = null;
        return;
      }
      // Reconcile asynchronous inference with the live frame using patch flow.
      let aligned: Pose | null = match;
      let previous = frame;
      for (const next of this.history) {
        if (next.time <= previous.time) continue;
        aligned = follow(previous, next, aligned);
        if (!aligned) break;
        previous = next;
      }
      if (!aligned) { this.candidate = null; return; }
      if (this.active && this.active.index !== aligned.index) this.reset(true);
      const confirmed = this.active?.index === aligned.index ||
        (this.candidate?.index === aligned.index && now - this.candidateAt < MAX_TRACK_AGE &&
        Math.hypot(this.candidate.x - aligned.x, this.candidate.y - aligned.y) < 0.16 &&
        Math.abs(Math.log(this.candidate.width / aligned.width)) < 0.35);
      if (!confirmed) {
        this.candidate = aligned;
        this.candidateAt = now;
        return;
      }
      this.confirmedAt = now;
      this.pose = aligned;
      this.previous = previous;
      if (!this.active) this.activate(aligned.index);
    } catch (error) {
      this.fail(error);
    } finally {
      this.scanBusy = false;
      this.nextScan = performance.now() + SCAN_INTERVAL;
    }
  }

  private activate(index: number) {
    const target = this.targets.find(item => item.index === index);
    if (!target) return;
    const group = new THREE.Group();
    group.visible = false;
    this.scene.add(group);
    const overlay = new ThreeArOverlayScene();
    const active = { index, group, overlay, ready: false };
    this.active = active;
    void overlay.create(target.overlay).then(object => {
      if (this.active !== active || this.disposed) { overlay.dispose(); return; }
      group.add(object);
      active.ready = true;
      overlay.setTargetVisible(true);
      this.callbacks.onTargetFound(index);
    }).catch(() => {
      overlay.dispose();
      if (this.active === active) this.reset(false);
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
        this.history.push(current);
        while (this.history.length && now - this.history[0].time > MAX_MATCH_AGE) this.history.shift();
        if (this.pose && this.previous) {
          const tracked = follow(this.previous, current, this.pose);
          if (!tracked || now - this.confirmedAt > MAX_TRACK_AGE) this.reset(true);
          else { this.pose = tracked; this.previous = current; }
        }
        if (this.candidate && this.history.length > 1) {
          const prior = this.history[this.history.length - 2];
          this.candidate = follow(prior, current, this.candidate);
        }
      } catch (error) { this.fail(error); return; }
    }
    if (!this.scanBusy && now >= this.nextScan) void this.scan(this.epoch);
    if (this.active && this.pose && this.previous) {
      this.renderPose(this.active, this.pose, this.previous.rect);
      this.active.overlay.update(elapsed);
    }
  }

  private renderPose(active: Active, pose: Pose, rect: Rect) {
    const video = this.video.getBoundingClientRect();
    const canvas = this.renderCanvas.getBoundingClientRect();
    if (!video.width || !canvas.width || !canvas.height || !rect.w || !rect.h) { active.group.visible = false; return; }
    const x = (video.left - canvas.left + (pose.x - rect.x) / rect.w * video.width) / canvas.width;
    const y = (video.top - canvas.top + (pose.y - rect.y) / rect.h * video.height) / canvas.height;
    const width = pose.width / rect.w * video.width / canvas.width;
    if (x < -0.1 || x > 1.1 || y < -0.1 || y > 1.1 || width < 0.06 || width > 1.6) {
      active.group.visible = false; return;
    }
    const depth = 2;
    this.camera.updateMatrixWorld();
    const local = new THREE.Vector3(x * 2 - 1, 1 - y * 2, 0).applyMatrix4(this.camera.projectionMatrixInverse);
    if (!Number.isFinite(local.z) || Math.abs(local.z) < 1e-6) return;
    local.multiplyScalar(-depth / local.z).applyMatrix4(this.camera.matrixWorld);
    const scale = width * 2 * depth / this.camera.projectionMatrix.elements[0];
    const rotation = this.camera.getWorldQuaternion(new THREE.Quaternion())
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -pose.angle));
    if (!active.group.visible) {
      active.group.position.copy(local);
      active.group.quaternion.copy(rotation);
      active.group.scale.setScalar(scale);
    } else {
      active.group.position.lerp(local, 0.24);
      active.group.quaternion.slerp(rotation, 0.24);
      active.group.scale.lerp(new THREE.Vector3(scale, scale, scale), 0.24);
    }
    active.group.visible = active.ready;
  }

  dispose() {
    this.disposed = true;
    this.pause();
    this.closeWorker();
  }
}
