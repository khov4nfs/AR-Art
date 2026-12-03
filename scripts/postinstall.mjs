#!/usr/bin/env node
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, chmodSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = process.cwd();
const binDir = join(root, "bin");

async function isBinaryWorking(binPath) {
  try {
    await run(binPath, ["-version"], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

function findSystemBinary(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const candidates = [
    process.env[name === "ffmpeg" ? "AR_ART_FFMPEG_PATH" : "AR_ART_FFPROBE_PATH"],
    join(binDir, exe),
    `/srv/apps/ar-art-tools/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
    name,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["-version"], { stdio: "ignore", timeout: 3000 });
      return candidate;
    } catch {
      // Continue search
    }
  }
  return null;
}

async function ensureFfmpegTools() {
  mkdirSync(binDir, { recursive: true });
  const exeFfmpeg = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const exeFfprobe = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";

  const localFfmpeg = join(binDir, exeFfmpeg);
  const localFfprobe = join(binDir, exeFfprobe);

  const ffmpegWorking = await isBinaryWorking(localFfmpeg);
  const ffprobeWorking = await isBinaryWorking(localFfprobe);

  if (ffmpegWorking && ffprobeWorking) {
    console.log("[postinstall] ffmpeg and ffprobe are ready in ./bin");
    return;
  }

  // Check system PATH or known server paths
  const sysFfmpeg = findSystemBinary("ffmpeg");
  const sysFfprobe = findSystemBinary("ffprobe");

  if (sysFfmpeg && sysFfprobe) {
    console.log(`[postinstall] Detected accessible ffmpeg (${sysFfmpeg}) and ffprobe (${sysFfprobe}).`);
    try {
      if (!ffmpegWorking && sysFfmpeg !== localFfmpeg) {
        if (existsSync(localFfmpeg)) unlinkSync(localFfmpeg);
        symlinkSync(sysFfmpeg, localFfmpeg);
      }
      if (!ffprobeWorking && sysFfprobe !== localFfprobe) {
        if (existsSync(localFfprobe)) unlinkSync(localFfprobe);
        symlinkSync(sysFfprobe, localFfprobe);
      }
      console.log("[postinstall] Linked system ffmpeg and ffprobe into ./bin");
      return;
    } catch (err) {
      console.warn("[postinstall] Could not symlink system binaries:", err.message);
    }
  }

  // If not found or link failed, download static binaries
  console.log("[postinstall] Downloading static ffmpeg and ffprobe binaries into ./bin...");
  try {
    execFileSync("npx", ["--yes", "ffbinaries", "ffmpeg", "ffprobe", `--output=${binDir}`], {
      stdio: "inherit",
      timeout: 120000,
    });
    chmodSync(localFfmpeg, 0o755);
    chmodSync(localFfprobe, 0o755);
    console.log("[postinstall] Successfully installed ffmpeg and ffprobe into ./bin");
  } catch (err) {
    console.warn("[postinstall] Warning: Automated ffmpeg download failed:", err.message);
    console.warn("[postinstall] You can install ffmpeg using your package manager or set AR_ART_FFMPEG_PATH.");
  }
}

// The production Docker base invokes this mode as root during image build.
// Never install OS packages as part of a normal workstation npm install.
function installProductionMedia() {
  const options = { stdio: "inherit", env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" } };
  execFileSync("apt-get", ["update"], options);
  const packages = ["ffmpeg", "libheif-examples", "ca-certificates"];
  // Debian releases with split libheif plugins require an explicit decoder
  // when installing with --no-install-recommends.
  for (const plugin of ["libheif-plugin-libde265", "libheif-plugin-aomdec"]) {
    try {
      execFileSync("apt-cache", ["show", plugin], { stdio: "ignore" });
      packages.push(plugin);
    } catch { /* Older releases bundle the decoder. */ }
  }
  execFileSync("apt-get", ["install", "-y", "--no-remove", "--no-install-recommends", ...packages], options);
  execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
  const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (!/\blibx264\b/.test(encoders)) throw new Error("Production FFmpeg requires libx264.");
  const decoders = execFileSync("ffmpeg", ["-hide_banner", "-decoders"], { encoding: "utf8" });
  for (const decoder of ["prores", "libvpx", "libvpx-vp9"]) {
    if (!decoders.includes(decoder)) throw new Error("Missing FFmpeg decoder: " + decoder);
  }
  console.log("[postinstall] Production media libraries installed.");
}

async function main() {
  if (process.argv.includes("--production-system")) {
    installProductionMedia();
    return;
  }
  if (!process.argv.includes("--production-assets")) {
    // Preserve existing non-production behavior.
    await ensureFfmpegTools().catch((error) => {
      console.warn("[postinstall] Non-fatal existing tool setup notice:", error);
    });
  }

  // Run in a separate process so failure propagates to npm install.
  try {
    await run(process.execPath, [join(root, "scripts", "prepare-ar-assets.mjs")], { timeout: 1500000, maxBuffer: 1024 * 1024 }).then(({ stdout, stderr }) => {
      if (stdout) process.stdout.write(stdout);
      if (stderr) process.stderr.write(stderr);
    });
  } catch (error) {
    console.error("[postinstall] Required AR asset setup failed:", error.stderr || error.message);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("[postinstall] Required production setup failed:", error.message);
  process.exitCode = 1;
});
