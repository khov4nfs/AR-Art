import * as THREE from "three";
import type { ArEngine } from "@/features/ar-experience/application/ports/ar-engine";
import type { ArExperienceCallbacks, ArExperienceConfig } from "@/features/ar-experience/domain/ar-experience";
import { PhysicalObjectFallback } from "./physical-object-fallback";

/** Mobile object recognition: no MindAR runtime, TFJS compiler or tracking
 * canvas. One bounded camera stream, one ONNX worker, one render context. */
export class PhysicalCameraEngine implements ArEngine {
  private stopped = false;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private tracker: PhysicalObjectFallback | null = null;
  private cleanup: (() => void) | null = null;

  async start(container: HTMLElement, config: ArExperienceConfig, callbacks: ArExperienceCallbacks) {
    const targets = "targets" in config ? config.targets :
      [config.targetImageUrl, ...(config.additionalTargetImageUrls ?? [])]
        .filter(Boolean).map(targetImageUrl => ({ index: config.targetIndex, overlay: config.overlay, targetImageUrl }));
    const video = document.createElement("video");
    const canvas = document.createElement("canvas");
    this.video = video;
    const scene = new THREE.Scene();
    // Approximate camera FOV. Physical pose is relative, not calibrated metric 3D.
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 100);
    const tracker = new PhysicalObjectFallback(video, canvas, scene, camera, targets, {
      ...callbacks,
      onError: error => { callbacks.onError(error); void this.stop(); },
    }, true);
    this.tracker = tracker;
    try {
      // Finish reference segmentation and neural model startup before camera
      // and WebGL allocation. The previous permission stream has been released.
      await tracker.prepareReferences();
      if (this.stopped) return;
      tracker.startupPhase("camera_request");
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 640, max: 960 },
          height: { ideal: 480, max: 960 }, frameRate: { ideal: 24, max: 30 } },
      });
      if (this.stopped) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.setAttribute("webkit-playsinline", "");
      video.srcObject = stream;
      Object.assign(video.style, { position: "absolute", display: "block", zIndex: "0", objectFit: "fill" });
      container.append(video);
      await video.play();
      if (this.stopped) return;
      tracker.startupPhase("renderer_init");
      const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
      this.renderer = renderer;
      renderer.setPixelRatio(1);
      renderer.setClearColor(0, 0);
      Object.assign(canvas.style, { position: "absolute", inset: "0", zIndex: "1", pointerEvents: "none" });
      container.append(canvas);
      const resize = () => {
        const w = container.clientWidth, h = container.clientHeight;
        if (!w || !h || !video.videoWidth || !video.videoHeight) return;
        const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
        const vw = video.videoWidth * scale, vh = video.videoHeight * scale;
        Object.assign(video.style, { width: vw + "px", height: vh + "px", left: (w-vw)/2 + "px", top: (h-vh)/2 + "px" });
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(container);
      video.addEventListener("resize", resize);
      const lost = (event: Event) => {
        event.preventDefault();
        callbacks.onError(new Error("AR graphics context lost. Restart the scanner."));
        void this.stop();
      };
      canvas.addEventListener("webglcontextlost", lost);
      this.cleanup = () => { observer.disconnect(); video.removeEventListener("resize", resize); canvas.removeEventListener("webglcontextlost", lost); };
      resize();
      tracker.resume();
      const started = performance.now();
      renderer.setAnimationLoop(() => {
        if (document.hidden) return;
        tracker.update((performance.now() - started) / 1000);
        renderer.render(scene, camera);
      });
      tracker.startupPhase("camera_ready");
      tracker.finishStartup("ready");
      callbacks.onScanning();
    } catch (error) {
      tracker.finishStartup("failed");
      await this.stop();
      throw error;
    }
  }

  async stop() {
    this.stopped = true;
    this.cleanup?.();
    this.cleanup = null;
    this.renderer?.setAnimationLoop(null);
    this.tracker?.dispose();
    this.tracker = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video.remove();
      this.video = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer.domElement.remove();
      this.renderer = null;
    }
  }
}
