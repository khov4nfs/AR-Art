#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";

const templates = new Set([".env.example", "deploy/.env.production.example"]);
const privateDirectories = new Set(["node_modules", ".git", ".next", ".npm-cache", ".docker-handoff-config", "backups", "data_smaple", "downloaded_drive_files", "everievn-main"]);
const generatedPrefixes = ["public/uploads/", "public/ar/assets/", "dist/", "out/", "build/", "bin/", "tools/", "temp/"];

function forbidden(path, mode) {
  const lower = path.toLowerCase();
  const segments = lower.split("/");
  const name = posix.basename(lower);
  if (mode === "160000" || mode === "120000") return true; // no submodule or symlink escapes
  if (segments.some(segment => privateDirectories.has(segment))) return true;
  if (generatedPrefixes.some(prefix => lower.startsWith(prefix))) return true;
  if (lower.startsWith("data/") && lower !== "data/.gitkeep") return true;
  if (name.startsWith(".env") && !templates.has(path)) return true;
  if ([".session-secret", "connect.md", ".netrc", "id_rsa", "id_ed25519"].includes(name)) return true;
  if (/\.(pem|key|p12|pfx|sqlite3?|db|zip|tar|tgz|gz|bak|tmp)$/i.test(name)) return true;
  return false;
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log("Usage: npm run release:zip -- [commit|tag|branch] (default: HEAD)");
    return;
  }
  if (args.length > 1 || args.some(arg => arg.startsWith("-"))) throw new Error("Expected at most one Git ref. Use --help.");
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const ref = args[0] ?? "HEAD";
  const commit = git(root, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"]).trim();
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error("Invalid resolved commit");

  const entries = git(root, ["ls-tree", "-r", "-z", commit]).split("\0").filter(Boolean).map(entry => {
    const tab = entry.indexOf("\t");
    return { mode: entry.slice(0, tab).split(" ")[0], path: entry.slice(tab + 1) };
  });
  const blocked = entries.filter(entry => forbidden(entry.path, entry.mode));
  if (blocked.length) {
    throw new Error("Ref contains prohibited release paths; remove them from the committed source before packaging:\n" +
      blocked.map(entry => "  " + JSON.stringify(entry.path)).join("\n"));
  }
  const paths = new Set(entries.map(entry => entry.path));
  for (const required of ["package.json", "package-lock.json", "Dockerfile", ".dockerignore", ".npmrc", "scripts/postinstall.mjs", "scripts/prepare-ar-assets.mjs", "public/ar/physical-assets.mjs", "deploy/setup-server.sh", "deploy/production.sh", "deploy/docker-compose.vps.yml", "deploy/verify-production.mjs"]) {
    if (!paths.has(required)) throw new Error("Ref is missing required release file: " + required);
  }

  const dirty = git(root, ["status", "--porcelain", "--untracked-files=no"]).trim();
  if (dirty) console.warn("[release] Uncommitted changes are excluded. Packaging committed ref only.");
  const label = "everievn-source-" + commit.slice(0, 12);
  const dir = join(root, "dist", "releases");
  const file = join(dir, label + ".zip");
  const checksum = file + ".sha256";
  const temp = join(dir, "." + label + "-" + randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    execFileSync("git", ["archive", "--format=zip", "-9", "--prefix=" + label + "/", "--output=" + temp, commit], { cwd: root, stdio: "inherit" });
    const digest = await sha256(temp);
    await writeFile(temp + ".sha256", digest + "  " + label + ".zip\n", { flag: "wx" });
    await rename(temp, file);
    await rename(temp + ".sha256", checksum);
    console.log("[release] Commit: " + commit);
    console.log("[release] ZIP: " + file);
    console.log("[release] SHA-256: " + digest);
    console.log("[release] Checksum: " + checksum);
  } finally {
    await rm(temp, { force: true });
    await rm(temp + ".sha256", { force: true });
  }
}
main().catch(error => {
  console.error("[release] " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
