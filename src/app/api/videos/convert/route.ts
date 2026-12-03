import { packedAlphaFilter, classifyBlackMatteFrame, blackMatteSequence, MATTE_SAMPLE_FRACTIONS, type MatteFrame, validVideoBackground, videoAlphaFilter, videoHasAlpha, type VideoBackground } from "@/features/artwork/domain/video-background";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { open, mkdir, readFile, readdir, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { NextResponse } from "next/server";

import {
  AR_VIDEO_CHUNK_SIZE,
  AR_VIDEO_MAX_SOURCE_SIZE,
  conversionChunkCount,
} from "@/features/artwork/domain/original-video";
import { ARTWORK_UPLOAD_MAX_FILE_SIZE } from "@/features/artwork/domain/artwork-create-form-schema";
import { ConversionLocks, MAX_PENDING_CONVERSIONS, sessionExpired, remainingUploadBytes } from "@/features/artwork/domain/video-conversion-sessions";
import { writeVideoChunk } from "@/features/artwork/infrastructure/local/write-video-chunk";
import { isVideoConverterToolUnavailable } from "@/features/artwork/domain/video-converter-errors";
import { getRequestUser } from "@/features/auth/infrastructure/local/request-user";

export const runtime = "nodejs";

const run = promisify(execFile);
const root = path.join(tmpdir(), "ar-art-video-conversions");
// Shared across route module reloads in the supported single-process deployment.
const processState = globalThis as typeof globalThis & { arVideoConversionLocks?: ConversionLocks };
const locks = processState.arVideoConversionLocks ??= new ConversionLocks();
const sessionKey = (id: string) => "session:" + id;

function resolveBinary(envVar: string | undefined, name: string): string {
  if (envVar && existsSync(/*turbopackIgnore: true*/ envVar)) return envVar;
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const candidates = [
    path.join(process.cwd(), "bin", exe),
    path.join(process.cwd(), "tools", exe),
    `/srv/apps/ar-art-tools/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ];
  for (const candidate of candidates) {
    if (existsSync(/*turbopackIgnore: true*/ candidate)) return candidate;
  }
  return envVar || name;
}

const ffmpeg = resolveBinary(process.env.AR_ART_FFMPEG_PATH, "ffmpeg");
const ffprobe = resolveBinary(process.env.AR_ART_FFPROBE_PATH, "ffprobe");
const VIDEO_CONVERTER_UNAVAILABLE = "Video conversion is unavailable on this server. Please try again later.";

async function ensureVideoConverterReady() {
  // Check before uploading up to 240 MB. Systemd/standalone deployments
  // must include both binaries; Docker builds may ship them in the image.
  try {
    await Promise.all([
      run(ffmpeg, ["-version"], { timeout: 5000, maxBuffer: 64 * 1024 }),
      run(ffprobe, ["-version"], { timeout: 5000, maxBuffer: 64 * 1024 }),
    ]);
  } catch (error) {
    console.error("AR video converter runtime unavailable:", isVideoConverterToolUnavailable(error) ? "binary missing or inaccessible" : "binary failed health check");
    fail(VIDEO_CONVERTER_UNAVAILABLE, 503);
  }
}

type Session = { owner: string; bytes: number; created: number; background?: VideoBackground; chunkSize?: number };

class ConversionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function fail(message: string, status = 400): never {
  throw new ConversionError(message, status);
}

function conversionDirectory(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    fail("Invalid conversion session.");
  }
  return path.join(root, id);
}

async function getSession(id: string, userId: string) {
  const directory = conversionDirectory(id);
  let info: Session;
  try {
    info = JSON.parse(await readFile(path.join(directory, "session.json"), "utf8")) as Session;
  } catch {
    return fail("Video conversion session expired or missing.", 404);
  }
  if (info.owner !== userId) fail("Video conversion session is not yours.", 403);
  const sourceStats = await stat(path.join(directory, "source.video")).catch(() => null);
  if (sessionExpired(info.created, sourceStats?.mtimeMs ?? info.created)) {
    await rm(directory, { recursive: true, force: true });
    fail("Video conversion session expired. Try saving again.", 410);
  }
  return { directory, info };
}

async function cleanupExpiredSessions() {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const release = locks.tryAcquire(sessionKey(entry.name));
    if (!release) continue; // Never remove an in-flight upload or encoding.
    const directory = path.join(root, entry.name);
    try {
      let meta: Session | null = null;
      try {
        meta = JSON.parse(await readFile(path.join(directory, "session.json"), "utf8")) as Session;
      } catch { /* An interrupted init may have left an incomplete directory. */ }
      const sourceStats = await stat(path.join(directory, "source.video")).catch(() => null);
      const directoryStats = await stat(directory).catch(() => null);
      const created = meta?.created ?? directoryStats?.mtimeMs;
      if (created !== undefined && sessionExpired(created, sourceStats?.mtimeMs ?? created)) {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      release();
    }
  }
}

async function reservedUploadBytes(entries: { name: string }[]) {
  let reserved = 0;
  for (const entry of entries) {
    const directory = path.join(root, entry.name);
    try {
      const meta = JSON.parse(await readFile(path.join(directory, "session.json"), "utf8")) as Session;
      const source = await stat(path.join(directory, "source.video"));
      reserved += remainingUploadBytes(meta.bytes, source.size);
    } catch {
      // Concurrent completion may remove a session; reserve conservatively.
      reserved += AR_VIDEO_MAX_SOURCE_SIZE;
    }
  }
  return reserved;
}

async function readChunk(request: Request, expectedLength: number) {
  if (!request.body) fail("No video data received.");
  const length = request.headers.get("content-length");
  if (length && Number(length) > expectedLength) fail("Video chunk exceeds its allowed size.", 413);
  const reader = request.body!.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > expectedLength) {
      await reader.cancel().catch(() => {});
      fail("Video chunk exceeds its allowed size.", 413);
    }
    parts.push(value);
  }
  if (total !== expectedLength) fail("Incomplete video chunk. Try saving again.", 408);
  return Buffer.concat(parts, total);
}

async function convert(directory: string, byteCount: number, background: VideoBackground = "auto") {
  const source = path.join(directory, "source.video");
  const output = path.join(directory, "converted.alpha.mp4");
  if ((await stat(source)).size !== byteCount) fail("Original video upload is incomplete.", 409);

  const started = Date.now();
  let probe: {
    streams?: Array<{ width?: number; height?: number; duration?: string; codec_name?: string; pix_fmt?: string; tags?: { alpha_mode?: string } }>;
    format?: { duration?: string };
  };
  try {
    const result = await run(
      ffprobe,
      ["-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height,duration,codec_name,pix_fmt:stream_tags=alpha_mode:format=duration", "-of", "json", source],
      { timeout: 12000, maxBuffer: 256 * 1024 },
    );
    probe = JSON.parse(result.stdout) as typeof probe;
  } catch (error) {
    if (isVideoConverterToolUnavailable(error)) {
      console.error("AR video converter ffprobe is missing or inaccessible.");
      return fail(VIDEO_CONVERTER_UNAVAILABLE, 503);
    }
    // An unsupported or damaged source is different from missing FFprobe.
    console.warn("AR video probe rejected the source:", error instanceof Error ? error.message.slice(0, 400) : "unknown probe error");
    return fail("Cannot read this MOV/MP4/WebM video.", 422);
  }
  const video = probe.streams?.[0];
  const width = video?.width ?? 0;
  const height = video?.height ?? 0;
  const duration = Number(probe.format?.duration ?? video?.duration);
  if (!width || !height || width * height > 6_000_000 || width > 3840 || height > 3840) {
    fail("Video resolution is too high for automatic AR conversion.", 422);
  }
  if (!Number.isFinite(duration) || duration <= 0 || duration > 60) {
    fail("Automatic AR conversion supports videos up to 60 seconds.", 422);
  }

  const hasAlpha = videoHasAlpha(video?.pix_fmt, video?.tags?.alpha_mode);
  let detected = false;
  if (!hasAlpha && background === "auto") {
    try {
      const samples: MatteFrame[] = [];
      for (const fraction of MATTE_SAMPLE_FRACTIONS) {
        const sample = await run(ffmpeg, ["-v","error","-nostdin","-threads","1","-ss",String(duration*fraction),
          "-i",source,"-an","-frames:v","1","-filter_threads","1","-vf","scale=32:32,format=rgb24","-f","rawvideo","pipe:1"],
          {encoding:"buffer",timeout:4000,maxBuffer:32*1024});
        const classification = classifyBlackMatteFrame(sample.stdout);
        samples.push(classification);
        if (classification === "other") break;
      }
      detected = blackMatteSequence(samples);
    } catch { detected=false; }
  }
  const matte = videoAlphaFilter(hasAlpha,background,detected);
  for (const crf of [24, 29, 34]) {
    const remaining = 82_000 - (Date.now() - started);
    if (remaining < 5_000) fail("Video conversion timed out. Try a shorter video.", 422);
    try {
      // Embed RGB and alpha in one conventional H.264 stream for Safari/WebGL.
      // The shader uses the left half as color and right half as an alpha mask.
      const decoder = video?.tags?.alpha_mode === "1" && ["vp8","vp9"].includes(video.codec_name ?? "")
        ? ["-c:v", video.codec_name === "vp9" ? "libvpx-vp9" : "libvpx"]
        : [];
      await run(ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-filter_complex_threads", "1", "-threads", "2",
        ...decoder, "-i", source, "-an",
        "-filter_complex",
        packedAlphaFilter(matte),
        "-map", "[v]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf),
        "-threads", "2", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        "-f", "mp4", output,
      ], { timeout: remaining, maxBuffer: 256 * 1024, killSignal: "SIGKILL" });
    } catch (error) {
      if (isVideoConverterToolUnavailable(error)) {
        console.error("AR video converter ffmpeg is missing or inaccessible.");
        return fail(VIDEO_CONVERTER_UNAVAILABLE, 503);
      }
      const detail = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr).slice(-1500) : "";
      console.warn("AR video encode failed:", { codec: video?.codec_name, width, height, duration, detail });
      if (typeof error === "object" && error !== null && "killed" in error && error.killed) {
        return fail("Video conversion timed out. Try a shorter video.", 422);
      }
      return fail("The server could not convert this video. Check the original file.", 422);
    }
    const size = (await stat(output)).size;
    if (size > 0 && size <= ARTWORK_UPLOAD_MAX_FILE_SIZE) return readFile(output);
  }
  return fail("Converted video is still over 6 MB. Try a shorter video.", 422);
}

export async function POST(request: Request) {
  try {
    const user = await getRequestUser(request);
    if (!user) return NextResponse.json({ error: "Please sign in to upload videos." }, { status: 401 });

    const url = new URL(request.url);
    const stage = url.searchParams.get("stage");
    const id = url.searchParams.get("id") ?? "";

    if (stage === "init") {
      const input = (await request.json()) as { size?: unknown; background?: unknown };
      if (input.background !== undefined && !validVideoBackground(input.background)) fail("Invalid video background mode.");
      const background = validVideoBackground(input.background) ? input.background : "auto";
      const bytes = Number(input.size);
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > AR_VIDEO_MAX_SOURCE_SIZE) {
        fail("Original video must be between 1 byte and 240 MB.", 413);
      }
      await ensureVideoConverterReady();
      const releaseAdmission = locks.tryAcquire("admission");
      if (!releaseAdmission) fail("Video converter is busy. Please try again shortly.", 429);
      try {
        await cleanupExpiredSessions();
        const active = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory());
        if (active.length >= MAX_PENDING_CONVERSIONS) fail("Video converter is busy. Please try again shortly.", 429);
        const reserved = await reservedUploadBytes(active);
        const disk = await statfs(root);
        if (disk.bavail * disk.bsize < reserved + bytes + 250 * 1024 * 1024) {
          fail("Video conversion is temporarily unavailable due to server storage.", 507);
        }
        const sessionId = randomUUID();
        const directory = conversionDirectory(sessionId);
        await mkdir(directory, { mode: 0o700 });
        try {
          await writeFile(path.join(directory, "session.json"), JSON.stringify({
            owner: user.id, bytes, created: Date.now(), background, chunkSize: AR_VIDEO_CHUNK_SIZE,
          } satisfies Session), { flag: "wx", mode: 0o600 });
          await writeFile(path.join(directory, "source.video"), "", { flag: "wx", mode: 0o600 });
        } catch (error) {
          await rm(directory, { recursive: true, force: true });
          throw error;
        }
        return NextResponse.json({
          id: sessionId,
          chunkSize: AR_VIDEO_CHUNK_SIZE,
          chunks: conversionChunkCount(bytes),
        }, { headers: { "cache-control": "no-store" } });
      } finally {
        releaseAdmission();
      }
    }

    conversionDirectory(id); // Validate before allocating a lock key.
    const releaseSession = locks.tryAcquire(sessionKey(id));
    if (!releaseSession) fail("A conversion operation is already running for this video.", 409);
    try {
      const { directory, info } = await getSession(id, user.id);
      if (stage === "cancel") {
        await rm(directory, { recursive: true, force: true });
        return NextResponse.json({ ok: true });
      }
      if (stage === "chunk") {
        const rawIndex = url.searchParams.get("index");
        const index = rawIndex === null ? NaN : Number(rawIndex);
        // Sessions created before rollout used 8 MiB chunks.
        const chunkSize = info.chunkSize ?? 8 * 1024 * 1024;
        const total = conversionChunkCount(info.bytes, chunkSize);
        if (!Number.isSafeInteger(index) || index < 0 || index >= total) {
          fail("Invalid video chunk number.");
        }
        const offset = index * chunkSize;
        const expectedLength = Math.min(chunkSize, info.bytes - offset);
        let data: Buffer;
        try {
          data = await readChunk(request, expectedLength);
        } catch (error) {
          if (error instanceof ConversionError) throw error;
          console.warn("AR video chunk body interrupted:", { index, expectedLength, aborted: request.signal.aborted });
          fail("Video chunk upload interrupted. Please retry.", 408);
        }
        const source = await open(path.join(directory, "source.video"), "r+");
        try {
          const result = await writeVideoChunk(source, offset, data);
          if (result === "conflict") fail("Video chunks are out of order or contain different data. Try saving again.", 409);
          if (result === "replayed") {
            const now = new Date();
            await source.utimes(now, now);
          }
        } finally {
          await source.close();
        }
        return NextResponse.json({ received: index + 1 });
      }

      if (stage === "finish") {
        const releaseEncoder = locks.tryAcquire("encoder");
        if (!releaseEncoder) {
          // Waiting clients keep their completed upload alive without resending it.
          const now = new Date();
          await utimes(path.join(directory, "source.video"), now, now);
          fail("Another video is being converted. Please try again shortly.", 429);
        }
        try {
          const result = await convert(directory, info.bytes, validVideoBackground(info.background) ? info.background : "auto");
          const body = result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength) as ArrayBuffer;
          return new Response(body, {
            status: 200,
            headers: {
              "content-type": "video/mp4",
              "content-length": String(result.byteLength),
              "cache-control": "no-store",
            },
          });
        } finally {
          try {
            await rm(directory, { recursive: true, force: true });
          } finally {
            releaseEncoder();
          }
        }
      }
      return fail("Unsupported video conversion operation.");
    } finally {
      releaseSession();
    }
  } catch (error) {
    if (error instanceof ConversionError) {
      return NextResponse.json({ error: error.message }, {
        status: error.status,
        headers: error.status === 429 ? { "Retry-After": "2" } : undefined,
      });
    }
    console.error("Video conversion failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Video converter is temporarily unavailable." }, { status: 500 });
  }
}