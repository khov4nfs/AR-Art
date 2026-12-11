import type { ArtworkRepository } from "@/features/artwork/application/ports/artwork-repository";
import { EVERIE_MVP_MAX_PRODUCTS, type Artwork, type CreateArtworkDraftInput, type UpdateArtworkInput } from "@/features/artwork/domain/artwork";
import { readArData, updateArData, type StoredArtwork } from "./ar-data";
import { computeArMediaSha256 } from "./target-hash";

function assertPublishCapacity(artworks: readonly Artwork[]) {
  if (artworks.filter(artwork => artwork.status === "published").length >= EVERIE_MVP_MAX_PRODUCTS) {
    throw new Error(`The current Everie MVP supports up to ${EVERIE_MVP_MAX_PRODUCTS} published products.`);
  }
}

const duplicateMessage = "This target image is already used by another AR artwork. Each AR product requires a unique scan image.";

function references(artwork: Artwork) {
  return [{ imagePath: artwork.targetImagePath, imageHash: artwork.targetImageHash }, ...(artwork.arConfig.additionalTargets ?? [])];
}

async function referenceHashes(artwork: Artwork) {
  // Bound file reads even for large reference sets.
  const hashes: Array<string | null | undefined> = [];
  for (const reference of references(artwork)) hashes.push(await computeArMediaSha256(reference.imagePath) ?? reference.imageHash);
  return hashes;
}

async function duplicateInRegistry(artwork: Artwork, others: readonly Artwork[]): Promise<Artwork | null> {
  const hashes = (await referenceHashes(artwork)).filter((hash): hash is string => Boolean(hash));
  const unique = new Set(hashes);
  if (unique.size !== hashes.length) return artwork;
  for (const other of others) {
    if (other.id === artwork.id) continue;
    if ((await referenceHashes(other)).some(hash => hash && unique.has(hash))) return other;
  }
  return null;
}

export class LocalArtworkRepository implements ArtworkRepository {
  async createDraft(input: CreateArtworkDraftInput): Promise<Artwork> {
    const now = new Date().toISOString();
    const artwork: StoredArtwork = {
      id: input.id, ownerId: input.ownerId, slug: input.slug,
      title: input.title, artistName: input.artistName,
      description: input.description, status: "draft",
      targetImagePath: input.targetImagePath, targetFilePath: input.targetFilePath,
      targetImageHash: input.targetImageHash ?? null,
      overlayPath: input.overlayPath, overlayType: input.overlayPath ? "video" : null,
      overlayAspectRatio: input.overlayAspectRatio, arMode: input.arMode, arConfig: input.arConfig,
      createdAt: now, publishedAt: null, viewCount: 0,
    };
    return updateArData(async data => {
      if (data.artworks.some(x => x.id === input.id || x.slug === input.slug))
        throw new Error("Artwork ID or slug already exists.");
      if (await duplicateInRegistry(artwork, data.artworks)) throw new Error(duplicateMessage);
      data.artworks.push(artwork);
      return artwork;
    });
  }

  async createArAssets(): Promise<void> {
    // Layer metadata is embedded in artwork.arConfig.layers.
  }
  async findById(id: string): Promise<Artwork | null> {
    return (await readArData()).artworks.find(x => x.id === id) ?? null;
  }
  async findPublishedBySlug(slug: string): Promise<Artwork | null> {
    return (await readArData()).artworks.find(x => x.slug === slug && x.status === "published") ?? null;
  }
  async findDuplicateTargetImage(targetHash: string, excludeId?: string): Promise<Artwork | null> {
    const data = await readArData();
    for (const artwork of data.artworks) {
      if (excludeId && artwork.id === excludeId) continue;
      for (const reference of [{ imagePath: artwork.targetImagePath, imageHash: artwork.targetImageHash }, ...(artwork.arConfig.additionalTargets ?? [])]) {
        const hash = await computeArMediaSha256(reference.imagePath) ?? reference.imageHash;
        if (hash === targetHash) return artwork;
      }
    }
    return null;
  }
  async findDuplicateTargetForArtwork(artwork: Artwork): Promise<Artwork | null> {
    return duplicateInRegistry(artwork, (await readArData()).artworks);
  }
  async listPublished(): Promise<Artwork[]> {
    return (await readArData()).artworks.filter(x => x.status === "published")
      .sort((a, b) => (a.publishedAt ?? a.createdAt).localeCompare(b.publishedAt ?? b.createdAt));
  }
  async listAll(): Promise<Artwork[]> {
    return (await readArData()).artworks.slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async listForOwner(ownerId: string): Promise<Artwork[]> {
    return (await readArData()).artworks.filter(x => x.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async updateForOwner(id: string, ownerId: string | null, input: UpdateArtworkInput): Promise<Artwork | null> {
    return updateArData(async data => {
      const current = data.artworks.find(x => x.id === id && x.ownerId === ownerId);
      if (!current) return null;
      if (input.status === "published" && current.status !== "published") {
        assertPublishCapacity(data.artworks);
        if (await duplicateInRegistry(current, data.artworks)) throw new Error(duplicateMessage);
      }
      current.title = input.title.trim(); current.artistName = input.artistName.trim();
      current.description = input.description.trim();
      current.publishedAt = input.status === "published" ? (current.publishedAt ?? new Date().toISOString()) : null;
      current.status = input.status;
      return structuredClone(current);
    });
  }
  async deleteForOwner(id: string, ownerId: string | null): Promise<Artwork | null> {
    return updateArData(data => {
      const index = data.artworks.findIndex(x => x.id === id && x.ownerId === ownerId);
      if (index < 0) return null;
      const removed = data.artworks.splice(index, 1)[0];
      for (const userId of Object.keys(data.collections)) {
        data.collections[userId] = data.collections[userId].filter(x => x !== id);
      }
      return removed;
    });
  }
  async countPublished(): Promise<number> {
    return (await readArData()).artworks.filter(x => x.status === "published").length;
  }
  async markPublished(id: string): Promise<Artwork> {
    return updateArData(async data => {
      const current = data.artworks.find(x => x.id === id);
      if (!current) throw new Error("Artwork draft not found.");
      if (current.status !== "published") {
        assertPublishCapacity(data.artworks);
        if (await duplicateInRegistry(current, data.artworks)) throw new Error(duplicateMessage);
        current.status = "published"; current.publishedAt = new Date().toISOString();
      }
      return structuredClone(current);
    });
  }
}
