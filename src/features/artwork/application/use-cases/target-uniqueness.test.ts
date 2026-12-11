import assert from "node:assert/strict";
import test from "node:test";
import { CreateArtworkUploadSession } from "./create-artwork-upload-session.ts";
import { PublishArtwork, EVERIE_MVP_MAX_PRODUCTS as publishLimit } from "./publish-artwork.ts";
import { EVERIE_MVP_MAX_PRODUCTS } from "../../domain/artwork.ts";
import type { ArtworkRepository } from "../ports/artwork-repository.ts";
import type { ArtworkStorage } from "../ports/artwork-storage.ts";
import type { Artwork, CreateArtworkDraftInput } from "../../domain/artwork.ts";

function createMockRepository(initialArtworks: Artwork[] = []): ArtworkRepository {
  const artworks = [...initialArtworks];
  return {
    async createDraft(input: CreateArtworkDraftInput): Promise<Artwork> {
      const artwork: Artwork = {
        ...input,
        status: "draft",
        overlayType: input.overlayPath ? "video" : null,
        createdAt: new Date().toISOString(),
        publishedAt: null,
      };
      artworks.push(artwork);
      return artwork;
    },
    async createArAssets(): Promise<void> {},
    async findById(id: string): Promise<Artwork | null> {
      return artworks.find((a) => a.id === id) ?? null;
    },
    async findPublishedBySlug(slug: string): Promise<Artwork | null> {
      return artworks.find((a) => a.slug === slug && a.status === "published") ?? null;
    },
    async findDuplicateTargetImage(targetHash: string, excludeId?: string): Promise<Artwork | null> {
      return artworks.find((a) => (!excludeId || a.id !== excludeId) && (a.targetImageHash === targetHash || a.arConfig.additionalTargets?.some(r => r.imageHash === targetHash))) ?? null;
    },
    async findDuplicateTargetForArtwork(artwork: Artwork): Promise<Artwork | null> {
      const hashes = [artwork.targetImageHash, ...(artwork.arConfig.additionalTargets ?? []).map(r => r.imageHash)].filter((hash): hash is string => Boolean(hash));
      if (new Set(hashes).size !== hashes.length) return artwork;
      for (const hash of hashes) {
        const duplicate = await this.findDuplicateTargetImage(hash, artwork.id);
        if (duplicate) return duplicate;
      }
      return null;
    },
    async listPublished(): Promise<Artwork[]> {
      return artworks.filter((a) => a.status === "published");
    },
    async listForOwner(ownerId: string): Promise<Artwork[]> {
      return artworks.filter((a) => a.ownerId === ownerId);
    },
    async listAll(): Promise<Artwork[]> {
      return [...artworks];
    },
    async updateForOwner(): Promise<Artwork | null> {
      return null;
    },
    async deleteForOwner(id: string): Promise<Artwork | null> {
      const idx = artworks.findIndex((a) => a.id === id);
      if (idx < 0) return null;
      return artworks.splice(idx, 1)[0] ?? null;
    },
    async countPublished(): Promise<number> {
      return artworks.filter((a) => a.status === "published").length;
    },
    async markPublished(id: string): Promise<Artwork> {
      const existing = artworks.find((a) => a.id === id);
      if (!existing) throw new Error("Artwork draft not found.");
      existing.status = "published";
      existing.publishedAt = new Date().toISOString();
      return existing;
    },
  };
}

function createMockStorage(): ArtworkStorage {
  return {
    async createSignedUpload(path: string) {
      return { path, token: "mock-token" };
    },
    async assertAssetsExist() {},
    async removeAssets() {},
    getPublicUrls(artwork: Artwork) {
      return {
        targetImageUrl: "https://test/" + artwork.targetImagePath,
        targetFileUrl: "https://test/" + artwork.targetFilePath,
        overlayUrl: null,
        arAssetUrls: {},
      };
    },
  };
}

test("rejects creating upload session when target image hash already exists", async () => {
  const existingArtwork: Artwork = {
    id: "existing-1",
    ownerId: "owner-1",
    slug: "existing-1",
    title: "Existing",
    artistName: "Artist",
    description: "",
    status: "published",
    targetImagePath: "existing-1/target.png",
    targetFilePath: "existing-1/target.mind",
    targetImageHash: "abc123hash",
    overlayPath: null,
    overlayType: null,
    overlayAspectRatio: null,
    arMode: "spatial_layers",
    arConfig: {},
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
  };

  const repository = createMockRepository([existingArtwork]);
  const storage = createMockStorage();
  const useCase = new CreateArtworkUploadSession(repository, storage, "test-bucket");

  await assert.rejects(
    async () => {
      await useCase.execute({
        ownerId: "owner-2",
        title: "New Artwork",
        artistName: "Artist 2",
        description: "",
        targetImageExtension: "png",
        targetAspectRatio: 1,
        targetImageHash: "abc123hash",
        arMode: "spatial_layers",
        spatialLayers: [],
      });
    },
    /Each AR product requires a unique scan image/i,
  );
});

test("allows creating upload session when target image hash is unique", async () => {
  const repository = createMockRepository([]);
  const storage = createMockStorage();
  const useCase = new CreateArtworkUploadSession(repository, storage, "test-bucket");

  const session = await useCase.execute({
    ownerId: "owner-1",
    title: "Unique Artwork",
    artistName: "Artist",
    description: "",
    targetImageExtension: "png",
    targetAspectRatio: 1,
    targetImageHash: "unique123hash",
    arMode: "spatial_layers",
    spatialLayers: [],
  });

  assert.ok(session.artworkId);
  const created = await repository.findById(session.artworkId);
  assert.equal(created?.targetImageHash, "unique123hash");
});

test("rejects publishing when target image hash collides with another artwork", async () => {
  const artwork1: Artwork = {
    id: "art-1",
    ownerId: "owner-1",
    slug: "art-1",
    title: "Artwork 1",
    artistName: "Artist",
    description: "",
    status: "published",
    targetImagePath: "art-1/target.png",
    targetFilePath: "art-1/target.mind",
    targetImageHash: "duplicate-hash",
    overlayPath: null,
    overlayType: null,
    overlayAspectRatio: null,
    arMode: "spatial_layers",
    arConfig: {},
    createdAt: new Date().toISOString(),
    publishedAt: new Date().toISOString(),
  };

  const artwork2Draft: Artwork = {
    id: "art-2",
    ownerId: "owner-1",
    slug: "art-2",
    title: "Artwork 2",
    artistName: "Artist",
    description: "",
    status: "draft",
    targetImagePath: "art-2/target.png",
    targetFilePath: "art-2/target.mind",
    targetImageHash: "duplicate-hash",
    overlayPath: null,
    overlayType: null,
    overlayAspectRatio: null,
    arMode: "spatial_layers",
    arConfig: {},
    createdAt: new Date().toISOString(),
    publishedAt: null,
  };

  const repository = createMockRepository([artwork1, artwork2Draft]);
  const storage = createMockStorage();
  const publishUseCase = new PublishArtwork(repository, storage);

  await assert.rejects(
    async () => {
      await publishUseCase.execute("art-2", "owner-1");
    },
    /Each AR product requires a unique scan image/i,
  );
});


test("new object-only upload requires foreground but no MindAR file; legacy clients retain their contract", async () => {
  const repository = createMockRepository();
  const useCase = new CreateArtworkUploadSession(repository, createMockStorage(), "test-bucket");
  const input = { ownerId:"owner",title:"Object",artistName:"Artist",description:"",targetImageExtension:"png" as const,targetAspectRatio:1,arMode:"spatial_layers" as const,spatialLayers:[] };
  await assert.rejects(useCase.execute({...input,trackingEngine:"object"}), /Foreground reference/);
  const session = await useCase.execute({...input,trackingEngine:"object",hasForeground:true});
  assert.equal(session.uploads.targetMind,undefined);
  assert.match(session.uploads.foreground?.path ?? "", /foreground\.png$/);
  assert.equal((await repository.findById(session.artworkId))?.targetFilePath,"");
  const legacy = await useCase.execute(input);
  assert.match(legacy.uploads.targetMind?.path ?? "", /target\.mind$/);
});


test("additional angles reserve image and foreground uploads on one artwork", async () => {
  const repository = createMockRepository();
  const useCase = new CreateArtworkUploadSession(repository, createMockStorage(), "test-bucket");
  const input = { ownerId:"owner",title:"Object",artistName:"Artist",description:"",targetImageExtension:"png" as const,targetAspectRatio:1,targetImageHash:"a".repeat(64),arMode:"spatial_layers" as const,spatialLayers:[],trackingEngine:"object" as const,hasForeground:true };
  const session = await useCase.execute({...input,additionalTargets:[{imageHash:"b".repeat(64)},{imageHash:"c".repeat(64)}]});
  assert.equal((await repository.listAll()).length, 1);
  assert.equal(session.uploads.additionalTargets?.length, 2);
  assert.match(session.uploads.additionalTargets?.[0].foreground.path ?? "", /references\/2\/foreground\.png$/);
  assert.equal((await repository.findById(session.artworkId))?.arConfig.additionalTargets?.[1].imageHash,"c".repeat(64));
  await assert.rejects(useCase.execute({...input,targetImageHash:"d".repeat(64),additionalTargets:[{imageHash:"d".repeat(64)}]}), /distinct/);
  await assert.rejects(useCase.execute({...input,targetImageHash:"d".repeat(64),additionalTargets:[{imageHash:"b".repeat(64)}]}), /unique scan image/);
});

test("publish rejects an additional view matching a previously saved product, even when covers differ", async () => {
  const repository = createMockRepository();
  const storage = createMockStorage();
  const create = new CreateArtworkUploadSession(repository, storage, "test");
  const input = { ownerId:"owner",title:"Object",artistName:"Artist",description:"",targetImageExtension:"png" as const,targetAspectRatio:1,arMode:"spatial_layers" as const,spatialLayers:[],trackingEngine:"object" as const,hasForeground:true };
  const first = await create.execute({...input,targetImageHash:"a".repeat(64),additionalTargets:[{imageHash:"b".repeat(64)}]});
  await new PublishArtwork(repository, storage).execute(first.artworkId, "owner");
  const second = await create.execute({...input,targetImageHash:"c".repeat(64),additionalTargets:[{imageHash:"d".repeat(64)}]});
  const draft = await repository.findById(second.artworkId);
  assert.ok(draft);
  draft.arConfig.additionalTargets![0].imageHash = "b".repeat(64);
  await assert.rejects(new PublishArtwork(repository, storage).execute(second.artworkId, "owner"), /unique scan image/);
  assert.equal(draft.status, "draft");
  draft.arConfig.additionalTargets![0].imageHash = "c".repeat(64);
  await assert.rejects(new PublishArtwork(repository, storage).execute(second.artworkId, "owner"), /unique scan image/);
});

test("upload session and publish support more than six and more than sixty unique scan images", async () => {
  const repository = createMockRepository();
  const storage = createMockStorage();
  const create = new CreateArtworkUploadSession(repository, storage, "test");
  const hash = (i: number) => i.toString(16).padStart(64, "0");
  const input = { ownerId:"owner",title:"Object",artistName:"Artist",description:"",targetImageExtension:"png" as const,targetAspectRatio:1,arMode:"spatial_layers" as const,spatialLayers:[],trackingEngine:"object" as const,hasForeground:true };
  const additionalTargets = Array.from({ length: 100 }, (_, i) => ({ imageHash: hash(i + 2) }));
  const session = await create.execute({...input,targetImageHash:hash(1),additionalTargets});
  assert.equal(session.uploads.additionalTargets?.length, 100);
  assert.match(session.uploads.additionalTargets?.at(-1)?.image.path ?? "", /references\/101\/target\.png$/);
  assert.equal((await repository.listAll()).length, 1);
  await new PublishArtwork(repository, storage).execute(session.artworkId, "owner");
  await assert.rejects(create.execute({...input,targetImageHash:hash(102),additionalTargets:[{imageHash:hash(101)}]}), /unique scan image/);
});

test("global product capacity allows the 100th publish, rejects the 101st and preserves drafts", async () => {
  assert.equal(EVERIE_MVP_MAX_PRODUCTS, 100);
  assert.equal(publishLimit, EVERIE_MVP_MAX_PRODUCTS);
  const repository = createMockRepository();
  const storage = createMockStorage();
  const create = new CreateArtworkUploadSession(repository, storage, "test");
  const publish = new PublishArtwork(repository, storage);
  const input = { ownerId:"owner",title:"Object",artistName:"Artist",description:"",targetImageExtension:"png" as const,targetAspectRatio:1,arMode:"spatial_layers" as const,spatialLayers:[] };
  const sessions = [];
  for (let i=0; i<101; i++) sessions.push(await create.execute({...input, targetImageHash:(i+1).toString(16).padStart(64,"0")}));
  for (const session of sessions.slice(0,100)) await publish.execute(session.artworkId,"owner");
  assert.equal(await repository.countPublished(),100);
  await assert.rejects(publish.execute(sessions[100].artworkId,"owner"), /up to 100 published products/);
  assert.equal((await repository.findById(sessions[100].artworkId))?.status,"draft");
  await publish.execute(sessions[0].artworkId,"owner");
  assert.equal(await repository.countPublished(),100);
  await repository.deleteForOwner(sessions[0].artworkId,"owner");
  await publish.execute(sessions[100].artworkId,"owner");
  assert.equal(await repository.countPublished(),100);
});
