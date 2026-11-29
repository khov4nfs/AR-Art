import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { isAdminRole } from "@/lib/adminSession";
import { getRequestUser } from "@/features/auth/infrastructure/local/request-user";
import { MAX_PHYSICAL_REFERENCES } from "@/features/ar-experience/domain/scanner-targets";
import { readArData, updateArData } from "@/features/artwork/infrastructure/local/ar-data";
import { arMediaDiskPath, LocalArtworkStorage } from "@/features/artwork/infrastructure/local/local-artwork-storage";

const MAX_BYTES = 6 * 1024 * 1024;
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getRequestUser(request);
  if (!user) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { id } = await context.params;
  const permitted = (ownerId: string | null) => isAdminRole(user.role) || ownerId === user.id;
  const written: string[] = [];
  try {
    const existing = (await readArData()).artworks.find(item => item.id === id && permitted(item.ownerId));
    if (!existing) return NextResponse.json({ error: "Product not found." }, { status: 404 });
    const length = Number(request.headers.get("content-length"));
    if (length > MAX_BYTES * MAX_PHYSICAL_REFERENCES + 65536) {
      return NextResponse.json({ error: "Reference upload is too large." }, { status: 413 });
    }
    const files = (await request.formData()).getAll("references");
    if (files.length > MAX_PHYSICAL_REFERENCES || files.some(file => !(file instanceof File) || !allowedTypes.has(file.type) || file.size <= 0 || file.size > MAX_BYTES)) {
      return NextResponse.json({ error: "Choose up to two JPG, PNG or WebP photos, 6 MB each." }, { status: 400 });
    }
    const primary = await sharp(arMediaDiskPath(existing.targetImagePath)).metadata();
    const ratio = (primary.width ?? 0) / (primary.height ?? 1);
    if (!ratio || !Number.isFinite(ratio)) throw new Error("Invalid primary target dimensions.");
    const normalized: Buffer[] = [];
    for (const file of files as File[]) {
      const image = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 20_000_000 }).autoOrient();
      const { data, info } = await image.resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true });
      if (info.width < 180 || info.height < 180 || Math.abs(info.width / info.height / ratio - 1) > 0.05) {
        return NextResponse.json({ error: "Use sharp, full-product photos cropped to the same aspect ratio and framing as the primary image." }, { status: 400 });
      }
      normalized.push(data);
    }
    const result = await updateArData(async (data) => {
      const item = data.artworks.find(work => work.id === id && permitted(work.ownerId));
      if (!item || item.targetImagePath !== existing.targetImagePath) return null;
      const oldPaths = item.arConfig.referenceImagePaths ?? [];
      const newPaths: string[] = [];
      for (const bytes of normalized) {
        const mediaPath = id + "/references/" + randomUUID().replaceAll("-", "") + ".jpg";
        const diskPath = arMediaDiskPath(mediaPath);
        await fs.mkdir(path.dirname(diskPath), { recursive: true });
        written.push(mediaPath);
        await fs.writeFile(diskPath, bytes, { flag: "wx" });
        newPaths.push(mediaPath);
      }
      item.arConfig = { ...item.arConfig, referenceImagePaths: newPaths };
      return { artwork: structuredClone(item), oldPaths };
    });
    if (!result) return NextResponse.json({ error: "Product changed. Reload and retry." }, { status: 409 });
    // State has committed; never remove the newly referenced files on response errors.
    written.length = 0;
    for (const oldPath of result.oldPaths) {
      await fs.rm(arMediaDiskPath(oldPath), { force: true }).catch(() => undefined);
    }
    return NextResponse.json({ product: { ...result.artwork, ...new LocalArtworkStorage().getPublicUrls(result.artwork) } });
  } catch (cause) {
    for (const mediaPath of written) await fs.rm(arMediaDiskPath(mediaPath), { force: true }).catch(() => undefined);
    console.error("AR reference update failed", cause);
    return NextResponse.json({ error: "Unable to update reference photos." }, { status: 500 });
  }
}
