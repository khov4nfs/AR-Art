#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile, stat, rename, copyFile, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_RELEASE, TRANSFORMERS_VERSION, MODEL_ID, MODEL_REVISION, RUNTIME_FILES, MODEL_FILES, SEGMENT_MODEL_ID, SEGMENT_MODEL_REVISION, SEGMENT_MODEL_FILES, REQUIRED_FILES } from "../public/ar/physical-assets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const destination = join(root, "public", "ar", "assets", ASSET_RELEASE);
const cache = process.env.AR_ASSET_CACHE_DIR ? resolve(process.env.AR_ASSET_CACHE_DIR, ASSET_RELEASE) : destination;
const marker = "manifest.json";
const npm = "https://unpkg.com/@huggingface/transformers@" + TRANSFORMERS_VERSION + "/dist/";
const MAX_BYTES = 100 * 1024 * 1024;

async function request(url, json = false) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180000), redirect: "follow" });
      if (!response.ok) throw new Error("HTTP " + response.status + " for " + url);
      if (json) return await response.json();
      const length = Number(response.headers.get("content-length"));
      if (length > MAX_BYTES) throw new Error("Asset exceeds size limit: " + url);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_BYTES) throw new Error("Invalid asset size: " + url);
      return bytes;
    } catch (error) {
      last = error;
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw last;
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifiedManifest(dir) {
  try {
    const manifest = JSON.parse(await readFile(join(dir, marker), "utf8"));
    if (manifest.release !== ASSET_RELEASE || Object.keys(manifest.files ?? {}).length !== REQUIRED_FILES.length) return null;
    for (const file of REQUIRED_FILES) {
      const entry = manifest.files[file];
      const path = join(dir, file);
      if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isSafeInteger(entry.size) ||
          entry.size <= 0 || entry.size > MAX_BYTES || (await stat(path)).size !== entry.size ||
          await hashFile(path) !== entry.sha256) return null;
    }
    return manifest;
  } catch { return null; }
}

async function specs() {
  // UNPKG publishes SRI hashes from the versioned npm package; HF publishes
  // Git blob IDs and LFS SHA-256 IDs at the pinned model revision.
  const runtime = await request(npm + "?meta", true);
  const result = [];
  for (const file of RUNTIME_FILES) {
    const entry = runtime.files?.find(item => item.path === "/dist/" + file);
    if (!entry || !/^sha256-[A-Za-z0-9+/=]+$/.test(entry.integrity ?? "") || !entry.size) throw new Error("Missing npm integrity for " + file);
    result.push({ file: "runtime/" + file, url: npm + file,
      mirrors: ["https://cdn.jsdelivr.net/npm/@huggingface/transformers@" + TRANSFORMERS_VERSION + "/dist/" + file], size: entry.size,
      sha256: Buffer.from(entry.integrity.slice(7), "base64").toString("hex") });
  }
  for (const [id, revision, modelFiles] of [[MODEL_ID, MODEL_REVISION, MODEL_FILES], [SEGMENT_MODEL_ID, SEGMENT_MODEL_REVISION, SEGMENT_MODEL_FILES]]) {
    const hf = "https://huggingface.co/" + id + "/resolve/" + revision + "/";
    const tree = "https://huggingface.co/api/models/" + id + "/tree/" + revision;
    const [modelRoot, modelOnnx] = await Promise.all([request(tree, true), request(tree + "/onnx", true)]);
    for (const file of modelFiles) {
    const entry = [...modelRoot, ...modelOnnx].find(item => item.path === file);
    if (!entry || !entry.size) throw new Error("Missing pinned model file " + file);
    const sha256 = entry.lfs?.oid ?? entry.lfs?.sha256;
    const gitSha = entry.oid;
    if (file.endsWith(".onnx") && !/^[a-f0-9]{64}$/.test(sha256 ?? "")) throw new Error("Missing model LFS SHA-256");
    if (!sha256 && !/^[a-f0-9]{40}$/.test(gitSha ?? "")) throw new Error("Missing model Git blob hash");
    result.push({ file: "models/" + id + "/" + file, url: hf + file,
      size: entry.lfs?.size ?? entry.size, sha256, gitSha });
    }
  }
  return result;
}

function verifyBytes(bytes, spec) {
  if (bytes.length !== spec.size) throw new Error("Size mismatch: " + spec.file + " (expected " + spec.size + ", received " + bytes.length + " bytes)");
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (spec.sha256 && hash !== spec.sha256) throw new Error("SHA-256 mismatch: " + spec.file);
  if (!spec.sha256) {
    const gitHash = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
    if (gitHash !== spec.gitSha) throw new Error("Git blob integrity mismatch: " + spec.file);
  }
  if (spec.file.endsWith(".wasm") && bytes.subarray(0, 4).toString("hex") !== "0061736d") throw new Error("Invalid WebAssembly binary");
  if (spec.file.endsWith(".json")) JSON.parse(bytes.toString("utf8"));
  return { size: bytes.length, sha256: hash };
}

// A CDN can return a truncated or stale response with HTTP 200. Retry the
// integrity check as well as the HTTP request, using a second versioned CDN.
async function downloadVerified(spec) {
  const urls = [spec.url, ...(spec.mirrors ?? [])];
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of urls) {
      try {
        const candidate = new URL(url);
        if (attempt > 0) candidate.searchParams.set("ar_retry", randomUUID());
        const bytes = await request(candidate.toString());
        return { bytes, entry: verifyBytes(bytes, spec) };
      } catch (error) {
        last = error;
        console.warn("[ar-assets] " + spec.file + " attempt " + (attempt + 1) + " from " + new URL(url).hostname + ": " + error.message);
      }
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  throw last;
}

async function atomicWrite(path, bytes) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID() + ".tmp";
  try { await writeFile(tmp, bytes, { flag: "wx" }); await rename(tmp, path); }
  finally { await rm(tmp, { force: true }); }
}

async function prepare(dir) {
  const existing = await verifiedManifest(dir);
  if (existing) return existing;
  const files = {};
  for (const spec of await specs()) {
    const path = join(dir, spec.file);
    // Repair only missing or invalid resources, not the whole model directory.
    try { files[spec.file] = verifyBytes(await readFile(path), spec); }
    catch {
      console.log("[ar-assets] Downloading " + spec.file);
      const { bytes, entry } = await downloadVerified(spec);
      files[spec.file] = entry;
      await atomicWrite(path, bytes);
    }
  }
  const manifest = { release: ASSET_RELEASE, files };
  await atomicWrite(join(dir, marker), JSON.stringify(manifest, null, 2) + "\n");
  if (!await verifiedManifest(dir)) throw new Error("AR asset verification failed after download");
  return manifest;
}

async function main() {
  if (await verifiedManifest(destination)) {
    console.log("[ar-assets] Verified local assets: " + ASSET_RELEASE);
    return;
  }
  const manifest = await prepare(cache);
  if (cache !== destination) {
    for (const file of REQUIRED_FILES) {
      const path = join(destination, file);
      await mkdir(dirname(path), { recursive: true });
      const tmp = path + "." + randomUUID() + ".tmp";
      try { await copyFile(join(cache, file), tmp); await rename(tmp, path); }
      finally { await rm(tmp, { force: true }); }
    }
    await atomicWrite(join(destination, marker), JSON.stringify(manifest, null, 2) + "\n");
  }
  if (!await verifiedManifest(destination)) throw new Error("AR public asset verification failed");
  console.log("[ar-assets] Ready: " + ASSET_RELEASE);
}

main().catch(error => {
  console.error("[ar-assets] Required physical recognition resources unavailable:", error);
  process.exitCode = 1;
});
