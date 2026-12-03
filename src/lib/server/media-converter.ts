import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function resolveFfmpegBinary(): string {
  const envVar = process.env.AR_ART_FFMPEG_PATH;
  if (envVar && existsSync(/*turbopackIgnore: true*/ envVar)) return envVar;
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const candidates = [
    path.join(process.cwd(), "bin", exe),
    path.join(process.cwd(), "tools", exe),
    `/srv/apps/ar-art-tools/${exe}`,
    `/usr/local/bin/${exe}`,
    `/usr/bin/${exe}`,
  ];
  for (const candidate of candidates) {
    if (existsSync(/*turbopackIgnore: true*/ candidate)) return candidate;
  }
  return envVar || exe;
}

export type SniffedMedia = "jpg" | "png" | "webp" | "gif" | "heic" | "mov" | "mp4" | "webm" | null;

/** Real media type from magic bytes; never trust the browser-sent MIME alone. */
export function sniffMedia(buf: Buffer): SniffedMedia {
  if (buf.length < 12) return null;

  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";

  // PNG
  if (buf.toString("hex", 0, 8) === "89504e470d0a1a0a") return "png";

  // WebP
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";

  // GIF
  if (buf.toString("ascii", 0, 4) === "GIF8") return "gif";

  // WebM / MKV
  if (buf.length >= 4 && buf.toString("hex", 0, 4) === "1a45dfa3") return "webm";

  // ISOBMFF box (HEIC/HEIF, QuickTime MOV, MP4)
  const boxType = buf.toString("ascii", 4, 8);
  if (boxType === "ftyp") {
    const brand = buf.toString("ascii", 8, 12);
    const compatible = buf.toString("ascii", 8, Math.min(buf.length, 64));
    if (/heic|heix|hevc|mif1|msf1|heim|heis/i.test(compatible)) return "heic";
    if (brand.startsWith("qt")) return "mov";
    if (/mp4|isom|avc1|iso2/i.test(compatible)) return "mp4";
    return "mov";
  }

  // Classic QuickTime atom boxes without ftyp header
  if (boxType === "moov" || boxType === "mdat" || boxType === "wide" || boxType === "free") {
    return "mov";
  }

  return null;
}

/**
 * Convert HEIC/HEIF to JPEG with FFmpeg or the production libheif decoder.
 */
export async function convertHeicBufferToJpeg(heicBuffer: Buffer): Promise<Buffer> {
  const ffmpeg = resolveFfmpegBinary();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const tmpIn = path.join(tmpdir(), `heic_in_${id}.heic`);

  await writeFile(tmpIn, heicBuffer);
  try {
    const { stdout } = await run(ffmpeg, [
      "-hide_banner",
      "-loglevel", "error",
      "-nostdin",
      "-y",
      "-i", tmpIn,
      "-frames:v", "1",
      "-q:v", "2",
      "-f", "image2",
      "-vcodec", "mjpeg",
      "pipe:1",
    ], {
      encoding: "buffer",
      maxBuffer: 30 * 1024 * 1024,
      timeout: 15000,
    });

    if (!stdout || stdout.length < 100) {
      throw new Error("FFmpeg produced empty JPEG output.");
    }

    return Buffer.from(stdout);
  } catch (ffmpegError) {
    // HEIC still-image demuxing differs between FFmpeg builds.
    const directory = await mkdtemp(path.join(tmpdir(), "everie-heif-"));
    try {
      const output = path.join(directory, "image.jpg");
      for (const binary of ["heif-dec", "heif-convert"]) {
        try {
          await run(binary, [tmpIn, output], { timeout: 15000, maxBuffer: 256 * 1024 });
          const files = (await readdir(directory)).filter((file) => /^image(?:-[0-9]+)?\.jpg$/.test(file)).sort();
          const first = files.includes("image.jpg") ? "image.jpg" : files[0];
          if (!first) throw new Error("HEIF decoder produced no JPEG.");
          const file = path.join(directory, first);
          const size = (await stat(file)).size;
          if (size < 100 || size > 30 * 1024 * 1024) throw new Error("Invalid JPEG size.");
          const bytes = await readFile(file);
          if (sniffMedia(bytes) === "jpg") return bytes;
          throw new Error("HEIF decoder produced invalid JPEG.");
        } catch {
          for (const file of await readdir(directory)) await rm(path.join(directory, file), { force: true });
        }
      }
      throw ffmpegError;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } finally {
    await rm(tmpIn, { force: true }).catch(() => {});
  }
}
