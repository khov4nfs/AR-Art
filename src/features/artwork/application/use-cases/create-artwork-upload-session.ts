import type { ArtworkRepository } from "@/features/artwork/application/ports/artwork-repository";
import type { ArtworkStorage } from "@/features/artwork/application/ports/artwork-storage";
import type {
  ArtworkArAssetType,
  ArtworkArLayerAnimation,
  ArtworkArLayerBlendMode,
  ArtworkArMode,
  ArtworkUploadSession,
} from "@/features/artwork/domain/artwork";

export interface SpatialUploadInput {
  extension: "jpg" | "jpeg" | "png" | "webp" | "heic" | "heif" | "mp4" | "webm" | "mov" | "glb";
  mimeType: string;
  assetType: ArtworkArAssetType;
  alphaPacking?: "side-by-side";
  fitToTarget?: boolean;
  aspectRatio?: number;
  transform: {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
  };
  animation: {
    type: ArtworkArLayerAnimation;
    speed?: number;
    amplitude?: number;
  };
  blendMode: ArtworkArLayerBlendMode;
}

export interface CreateUploadSessionInput {
  ownerId: string;
  title: string;
  artistName: string;
  description: string;
  targetImageExtension: "jpg" | "jpeg" | "png" | "webp" | "heic" | "heif";
  targetAspectRatio: number;
  targetImageHash?: string | null;
  additionalTargets?: Array<{ imageHash: string }>;
  hasForeground?: boolean;
  trackingEngine?: "object";
  arMode: ArtworkArMode;
  overlayExtension?: "mp4" | "webm" | "mov";
  overlayAspectRatio?: number;
  spatialLayers: SpatialUploadInput[];
}

function slugify(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70);
}

export class CreateArtworkUploadSession {
  constructor(
    private readonly repository: ArtworkRepository,
    private readonly storage: ArtworkStorage,
    private readonly bucket: string,
  ) {}

  async execute(input: CreateUploadSessionInput): Promise<ArtworkUploadSession> {
    if (input.targetImageHash) {
      const duplicate = await this.repository.findDuplicateTargetImage(input.targetImageHash);
      if (duplicate) {
        throw new Error("This target image is already used by another AR artwork. Each AR product requires a unique scan image.");
      }
    }

    const additional = input.additionalTargets ?? [];
    if (additional.length && (input.trackingEngine !== "object" || !input.hasForeground || !input.targetImageHash)) {
      throw new Error("Additional scan images require object tracking, foreground masks and a primary image hash.");
    }
    const hashes = new Set([input.targetImageHash]);
    for (const reference of additional) {
      if (!/^[a-f0-9]{64}$/.test(reference.imageHash) || hashes.has(reference.imageHash))
        throw new Error("Each scan image must be distinct.");
      hashes.add(reference.imageHash);
      if (await this.repository.findDuplicateTargetImage(reference.imageHash))
        throw new Error("This target image is already used by another AR artwork. Each AR product requires a unique scan image.");
    }
    const id = crypto.randomUUID();
    const suffix = id.slice(0, 8);
    const baseSlug = slugify(input.title) || "artwork";
    const slug = `${baseSlug}-${suffix}`;

    const targetImagePath = `${id}/target.${input.targetImageExtension}`;
    if (input.trackingEngine === "object" && !input.hasForeground) throw new Error("Foreground reference is required.");
    // Empty string is the backward-compatible absence marker in the local registry.
    const targetFilePath = input.trackingEngine === "object" ? "" : `${id}/target.mind`;
    const foregroundPath = input.hasForeground ? `${id}/foreground.png` : undefined;
    const overlayPath = input.overlayExtension
      ? `${id}/overlay.${input.overlayExtension}`
      : null;

    const spatialLayers = input.spatialLayers.map((layer, index) => {
      const layerId = crypto.randomUUID();
      const assetPath = `${id}/layers/${String(index + 1).padStart(2, "0")}-${layerId.slice(0, 8)}.${layer.extension}`;
      return { layerId, assetPath, input: layer };
    });

    const additionalTargets = additional.map((reference, index) => ({
      imagePath: `${id}/references/${index + 2}/target.png`,
      foregroundPath: `${id}/references/${index + 2}/foreground.png`,
      imageHash: reference.imageHash,
    }));
    const arConfig = {
      ...(additionalTargets.length ? { additionalTargets } : {}),
      targetAspectRatio: input.targetAspectRatio,
      ...(foregroundPath ? { foregroundPath } : {}),
      ...(input.arMode === "motion_extract"
        ? { thresholdLow: 0.08, thresholdHigh: 0.18 }
        : input.arMode === "transparent_motion"
          ? { thresholdLow: 0.08, thresholdHigh: 0.18 }
          : {}),
      ...(input.arMode === "spatial_layers"
        ? {
            layers: spatialLayers.map(({ layerId, assetPath, input: layer }) => ({
              id: layerId,
              type: layer.assetType,
              assetPath,
              mimeType: layer.mimeType,
              aspectRatio: layer.aspectRatio,
              alphaPacking: layer.alphaPacking,
              fitToTarget: layer.fitToTarget,
              transform: layer.transform,
              animation: layer.animation,
              blendMode: layer.blendMode,
            })),
          }
        : {}),
    };

    await this.repository.createDraft({
      id,
      ownerId: input.ownerId,
      slug,
      title: input.title,
      artistName: input.artistName,
      description: input.description,
      targetImagePath,
      targetFilePath,
      targetImageHash: input.targetImageHash ?? null,
      overlayPath,
      overlayAspectRatio: input.overlayAspectRatio ?? null,
      arMode: input.arMode,
      arConfig,
    });

    if (spatialLayers.length > 0) {
      await this.repository.createArAssets(
        spatialLayers.map(({ layerId, assetPath, input: layer }) => ({
          id: layerId,
          artworkId: id,
          assetType: layer.assetType,
          storagePath: assetPath,
          mimeType: layer.mimeType,
          metadata: {
            aspectRatio: layer.aspectRatio ?? null,
            alphaPacking: layer.alphaPacking ?? null,
            fitToTarget: layer.fitToTarget ?? null,
            transform: layer.transform,
            animation: layer.animation,
            blendMode: layer.blendMode,
          },
        })),
      );
    }

    const [targetImage, targetMind, overlay, ...layerSlots] = await Promise.all([
      this.storage.createSignedUpload(targetImagePath),
      targetFilePath ? this.storage.createSignedUpload(targetFilePath) : Promise.resolve(null),
      overlayPath ? this.storage.createSignedUpload(overlayPath) : Promise.resolve(null),
      ...spatialLayers.map((layer) => this.storage.createSignedUpload(layer.assetPath)),
    ]);

    const foreground = foregroundPath ? await this.storage.createSignedUpload(foregroundPath) : undefined;
    const additionalSlots = await Promise.all(additionalTargets.map(async (reference) => ({
      image: await this.storage.createSignedUpload(reference.imagePath),
      foreground: await this.storage.createSignedUpload(reference.foregroundPath),
    })));
    return {
      artworkId: id,
      slug,
      bucket: this.bucket,
      uploads: {
        targetImage,
        ...(additionalSlots.length ? { additionalTargets: additionalSlots } : {}),
        ...(targetMind ? { targetMind } : {}),
        ...(foreground ? { foreground } : {}),
        ...(overlay ? { overlay } : {}),
        spatialLayers: layerSlots.map((slot, index) => ({
          id: spatialLayers[index]!.layerId,
          slot: slot!,
        })),
      },
    };
  }
}