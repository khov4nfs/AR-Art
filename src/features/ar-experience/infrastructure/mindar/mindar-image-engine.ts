import * as THREE from "three";

import type { ArEngine } from "@/features/ar-experience/application/ports/ar-engine";
import type {
  ArExperienceCallbacks,
  ArExperienceConfig,
} from "@/features/ar-experience/domain/ar-experience";
import { ThreeArOverlayScene } from "@/features/ar-experience/infrastructure/three/three-ar-overlay-scene";
import { PhysicalObjectFallback } from "@/features/ar-experience/infrastructure/physical/physical-object-fallback";
import { AnchorPoseSmoother } from "@/features/ar-experience/infrastructure/mindar/anchor-pose-smoother";

type MindArAnchor = {
  group: THREE.Group;
  onTargetFound?: () => void;
  onTargetLost?: () => void;
};

type MindArRuntime = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
  video?: HTMLVideoElement;
  cssRenderer?: { domElement: HTMLElement; setSize?: (width: number, height: number) => void };
  addAnchor(index: number): MindArAnchor;
  start(): Promise<void>;
  stop(): Promise<void> | void;
  resize(): void;
};

type MindArConstructor = new (options: {
  container: HTMLElement;
  imageTargetSrc: string;
  uiLoading?: "yes" | "no";
  uiScanning?: "yes" | "no";
  uiError?: "yes" | "no";
  filterMinCF?: number;
  filterBeta?: number;
  warmupTolerance?: number;
  missTolerance?: number;
  maxTrack?: number;
}) => MindArRuntime;

type MindArModule = { MindARThree: MindArConstructor };

let mindArModule: MindArModule | null = null;
let mindArModulePromise: Promise<MindArModule> | null = null;

function loadMindArRuntime() {
  if (mindArModule) return Promise.resolve(mindArModule);

  if (!mindArModulePromise) {
    mindArModulePromise = (
      import("mind-ar/dist/mindar-image-three.prod.js") as unknown as Promise<MindArModule>
    )
      .then((module) => {
        mindArModule = module;
        return module;
      })
      .catch((cause) => {
        mindArModulePromise = null;
        throw cause;
      });
  }

  return mindArModulePromise;
}

export function preloadMindArRuntime() {
  return loadMindArRuntime().then(() => undefined);
}

function getPreloadedMindArRuntime() {
  if (!mindArModule) {
    throw new Error("AR engine is still loading. Wait a moment and try again.");
  }

  return mindArModule;
}

export class MindArImageEngine implements ArEngine {
  private runtime: MindArRuntime | null = null;
  private overlayScenes = new Map<number, ThreeArOverlayScene>();
  private visibleTargets = new Set<number>();
  private poseSmoothers = new Map<number, AnchorPoseSmoother>();
  private physicalFallback: PhysicalObjectFallback | null = null;
  private started = false;
  private cleanupViewportSync: (() => void) | null = null;

  async start(
    container: HTMLElement,
    config: ArExperienceConfig,
    callbacks: ArExperienceCallbacks,
  ) {
    if (this.runtime) await this.stop();

    try {
      const mindArModule = getPreloadedMindArRuntime();
      const targets = "targets" in config
        ? config.targets
        : [{ index: config.targetIndex, overlay: config.overlay, targetImageUrl: config.targetImageUrl }];
      if (!targets.length) throw new Error("No artwork targets are ready.");
      // Opt-in A/B diagnostic: leave the MindAR camera and projection running,
      // but suppress planar recognition callbacks and overlays to isolate AI.
      const params = new URLSearchParams(window.location.search);
      const physicalOnly = params.get("debug") === "1" && params.get("tracking") === "physical";

      const runtime = new mindArModule.MindARThree({
        container,
        imageTargetSrc: config.targetUrl,
        maxTrack: 1,
        // MindAR OneEuroFilter: damp noisy estimates while retaining responsiveness.
        filterMinCF: 0.001,
        filterBeta: 300,
        warmupTolerance: 8,
        missTolerance: 8,
        uiLoading: "no",
        uiScanning: "no",
        uiError: "no",
      });
      this.runtime = runtime;
      const { renderer, scene, camera } = runtime;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

      // Synchronize container size to the renderer and CSS renderer immediately
      // before camera start so canvas does not start with default 300x150 dimensions in the top-left corner.
      if (container.clientWidth > 0 && container.clientHeight > 0) {
        renderer.setSize(container.clientWidth, container.clientHeight);
        Object.assign(renderer.domElement.style, {
          width: `${container.clientWidth}px`,
          height: `${container.clientHeight}px`,
        });
        if (runtime.cssRenderer) {
          runtime.cssRenderer.setSize?.(container.clientWidth, container.clientHeight);
          if (runtime.cssRenderer.domElement) {
            Object.assign(runtime.cssRenderer.domElement.style, {
              width: `${container.clientWidth}px`,
              height: `${container.clientHeight}px`,
            });
          }
        }
      }

      const anchors = new Map<number, MindArAnchor>();
      const ensureOverlay = (target: typeof targets[number]) => {
        if (this.runtime !== runtime || this.overlayScenes.has(target.index)) return;
        const smoother = this.poseSmoothers.get(target.index);
        if (!smoother) return;

        const overlayScene = new ThreeArOverlayScene();
        this.overlayScenes.set(target.index, overlayScene);
        overlayScene.setTargetVisible(this.visibleTargets.has(target.index));
        void overlayScene.create(target.overlay).then((overlay) => {
          if (this.runtime !== runtime || this.overlayScenes.get(target.index) !== overlayScene) {
            overlayScene.dispose();
            return;
          }
          smoother.pivot.add(overlay);
        }).catch((cause: unknown) => {
          overlayScene.dispose();
          if (this.overlayScenes.get(target.index) === overlayScene) {
            this.overlayScenes.delete(target.index);
            callbacks.onError(cause instanceof Error ? cause : new Error("Unable to load artwork AR layers."));
          }
        });
      };

      for (const target of targets) {
        const anchor = runtime.addAnchor(target.index);
        anchors.set(target.index, anchor);
        const smoother = new AnchorPoseSmoother(anchor.group);
        this.poseSmoothers.set(target.index, smoother);
        anchor.onTargetFound = () => {
          if (this.runtime !== runtime || physicalOnly) return;
          this.visibleTargets.add(target.index);
          this.physicalFallback?.pause();
          smoother.reset();
          this.overlayScenes.get(target.index)?.setTargetVisible(true);
          if (this.started) ensureOverlay(target);
          callbacks.onTargetFound(target.index);
        };
        anchor.onTargetLost = () => {
          if (this.runtime !== runtime || physicalOnly) return;
          this.visibleTargets.delete(target.index);
          smoother.reset();
          this.overlayScenes.get(target.index)?.setTargetVisible(false);
          callbacks.onTargetLost(target.index);
          if (this.visibleTargets.size === 0) this.physicalFallback?.resume();
        };
      }

      // Request tracking first so Safari has the same camera permission path.
      await runtime.start();

      const cameraVideo = runtime.video ?? container.querySelector<HTMLVideoElement>("video");
      if (!cameraVideo || !(cameraVideo.srcObject instanceof MediaStream)) {
        throw new Error("Camera started but the live preview stream is unavailable.");
      }

      cameraVideo.muted = true;
      cameraVideo.defaultMuted = true;
      cameraVideo.playsInline = true;
      cameraVideo.autoplay = true;
      cameraVideo.setAttribute("muted", "");
      cameraVideo.setAttribute("playsinline", "");
      cameraVideo.setAttribute("webkit-playsinline", "");
      cameraVideo.setAttribute("autoplay", "");
      Object.assign(cameraVideo.style, {
        zIndex: "0", display: "block", visibility: "visible", opacity: "1", background: "#000",
      });

      Object.assign(renderer.domElement.style, {
        zIndex: "1", pointerEvents: "none", background: "transparent",
      });
      if (runtime.cssRenderer?.domElement) {
        Object.assign(runtime.cssRenderer.domElement.style, {
          zIndex: "2", pointerEvents: "none",
        });
      }

      this.bindViewportSync(runtime, container);
      // Execute resize immediately to ensure canvas and video conform to container viewport
      runtime.resize();
      try {
        await cameraVideo.play();
      } catch {
        // Safari may reject redundant play() when the camera is already live.
      }

      this.started = true;
      if (params.get("tracking") !== "planar" && targets.some(target => target.targetImageUrl)) {
        this.physicalFallback = new PhysicalObjectFallback(cameraVideo, renderer.domElement, scene, camera, targets, callbacks);
        if (!this.visibleTargets.size) this.physicalFallback.resume();
      }
      const clock = new THREE.Clock();
      let lastElapsed = 0;
      renderer.setAnimationLoop(() => {
        const elapsed = clock.getElapsedTime();
        const delta = elapsed - lastElapsed;
        lastElapsed = elapsed;
        for (const smoother of this.poseSmoothers.values()) smoother.update(delta);
        for (const overlayScene of this.overlayScenes.values()) overlayScene.update(elapsed);
        this.physicalFallback?.update(elapsed);
        renderer.render(scene, camera);
      });
      if (!this.visibleTargets.size) callbacks.onScanning();

      // Prepare the single-artwork layer immediately; in universal mode only
      // prepare the recognized artwork, keeping other videos/GLBs unloaded.
      if (!physicalOnly && !("targets" in config)) ensureOverlay(targets[0]!);
      for (const target of targets) {
        if (this.visibleTargets.has(target.index)) ensureOverlay(target);
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("Unable to start the AR camera.");
      callbacks.onError(error);
      await this.stop();
      throw error;
    }
  }

  private bindViewportSync(runtime: MindArRuntime, container: HTMLElement) {
    this.cleanupViewportSync?.();

    let frameId: number | null = null;
    let settleTimer: number | null = null;

    const resize = () => {
      if (this.runtime !== runtime || !container.isConnected) return;
      if (container.clientWidth <= 0 || container.clientHeight <= 0) return;
      runtime.resize();
    };

    const scheduleResize = () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        resize();
        window.requestAnimationFrame(resize);
      });

      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(resize, 250);
    };

    const resizeObserver = new ResizeObserver(scheduleResize);
    resizeObserver.observe(container);
    window.addEventListener("resize", scheduleResize, { passive: true });
    window.addEventListener("orientationchange", scheduleResize, { passive: true });
    window.visualViewport?.addEventListener("resize", scheduleResize, { passive: true });
    window.visualViewport?.addEventListener("scroll", scheduleResize, { passive: true });

    this.cleanupViewportSync = () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", scheduleResize);
      window.removeEventListener("orientationchange", scheduleResize);
      window.visualViewport?.removeEventListener("resize", scheduleResize);
      window.visualViewport?.removeEventListener("scroll", scheduleResize);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      this.cleanupViewportSync = null;
    };

    scheduleResize();
  }

  async stop() {
    this.cleanupViewportSync?.();
    this.physicalFallback?.dispose();
    this.physicalFallback = null;
    for (const overlayScene of this.overlayScenes.values()) overlayScene.dispose();
    this.overlayScenes.clear();
    this.visibleTargets.clear();
    this.poseSmoothers.clear();

    if (!this.runtime) return;
    const runtime = this.runtime;
    this.runtime = null;
    runtime.renderer.setAnimationLoop(null);

    if (this.started) {
      try {
        await runtime.stop();
      } catch {
        // Some browsers can report a redundant video-stop error during teardown.
      }
    }

    this.started = false;
    const canvas = runtime.renderer.domElement;
    canvas.parentElement?.removeChild(canvas);
    runtime.renderer.dispose();
  }
}
