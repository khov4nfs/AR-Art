#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { access, lstat, mkdir, readdir, realpath, rename, symlink, mkdtemp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hostname } from "node:os";

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// A Next trace may copy a subset of data/public into the build directory.
// Never switch away from a non-identical runtime copy (which could contain
// newer user records). Only relocate copies proven identical to the root.
async function identicalSubset(copy, original) {
  const a = await info(copy), b = await info(original);
  if (!a || !b || a.isSymbolicLink() || b.isSymbolicLink()) return false;
  if (a.isDirectory() && b.isDirectory()) {
    for (const name of await readdir(copy)) {
      if (!await identicalSubset(join(copy, name), join(original, name))) return false;
    }
    return true;
  }
  return a.isFile() && b.isFile() && a.size === b.size &&
    await digest(copy) === await digest(original);
}

export async function prepareStandalone(root) {
  root = await realpath(root);
  const standalone = join(root, ".next", "standalone");
  const server = join(standalone, "server.js");
  await access(server);
  await access(join(root, ".next", "static"));
  await access(join(root, "public"));
  await mkdir(join(root, "data"), { recursive: true });
  await mkdir(join(root, "public", "uploads", "ar"), { recursive: true });
  const links = [
    [join(standalone, "data"), join(root, "data")],
    [join(standalone, "public"), join(root, "public")],
    [join(standalone, ".next", "static"), join(root, ".next", "static")],
  ];
  // Preflight all destinations before changing any of them.
  for (const [destination, source] of links) {
    const entry = await info(destination);
    if (!entry) continue;
    if (entry.isSymbolicLink()) {
      if (await realpath(destination) !== await realpath(source)) {
        throw new Error("Unexpected standalone symlink: " + destination);
      }
    } else if (!entry.isDirectory() || !await identicalSubset(destination, source)) {
      throw new Error("Standalone contains different data/assets at " + destination +
        ". Preserve and reconcile that directory with the project root before starting. Nothing was overwritten.");
    }
  }
  for (const [destination, source] of links) {
    const entry = await info(destination);
    if (entry?.isSymbolicLink()) continue;
    if (entry) {
      // Keep redundant traced copies out of the serving directory.
      // These are build artifacts, verified byte-for-byte against root.
      const preserved = await mkdtemp(join(root, ".next", "standalone-copy-"));
      await rename(destination, join(preserved, "original"));
    }
    await mkdir(dirname(destination), { recursive: true });
    await symlink(source, destination, "dir");
  }
  return server;
}

async function main() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  process.env.NODE_ENV = "production";
  // Preserve Next's normal root .env precedence, including .env.local.
  // Resolve @next/env through the installed Next package, not a new dependency.
  const require = createRequire(import.meta.url);
  const nextRequire = createRequire(require.resolve("next/package.json"));
  nextRequire("@next/env").loadEnvConfig(root, false);
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!["-p", "--port", "-H", "--hostname"].includes(key) || !args[i+1] || args[i+1].startsWith("-")) {
      throw new Error("Usage: npm start -- [-p PORT] [-H HOSTNAME]");
    }
    process.env[key === "-p" || key === "--port" ? "PORT" : "AR_BIND_HOST"] = args[++i];
  }
  const inheritedHost = process.env.HOSTNAME;
  process.env.HOSTNAME = process.env.AR_BIND_HOST ||
    (inheritedHost && inheritedHost !== hostname() ? inheritedHost : "127.0.0.1");
  process.env.PORT ||= "3000";
  if (!/^\d+$/.test(process.env.PORT) || Number(process.env.PORT) < 1 || Number(process.env.PORT) > 65535) {
    throw new Error("PORT must be 1–65535.");
  }
  process.env.COOKIE_SECURE ||= "true";
  for (const [variable, name] of [["AR_ART_FFMPEG_PATH", "ffmpeg"], ["AR_ART_FFPROBE_PATH", "ffprobe"]]) {
    const configured = process.env[variable];
    if (configured?.includes("/")) process.env[variable] = resolve(root, configured);
    else if (!configured) {
      for (const dir of ["bin", "tools"]) {
        const candidate = join(root, dir, name);
        try { await access(candidate); process.env[variable] = candidate; break; } catch { /* use system fallback */ }
      }
    }
  }
  const server = await prepareStandalone(root);
  console.log("[standalone] Starting " + process.env.HOSTNAME + ":" + process.env.PORT + " with original project data and public assets");
  // The generated entry changes cwd to its own directory. Links above keep
  // existing filesystem storage and uploads rooted in the original project.
  await import(pathToFileURL(server).href);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error("[standalone]", error.message); process.exitCode = 1; });
}
