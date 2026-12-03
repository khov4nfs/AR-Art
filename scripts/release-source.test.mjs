import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./release-source.mjs", import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "everie-release-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const put = (path, body) => { const dest = join(root, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, body); };
  git("init", "-q");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release-test@example.invalid");
  for (const path of ["package.json", "package-lock.json", "Dockerfile", ".dockerignore", ".npmrc", "scripts/postinstall.mjs", "scripts/prepare-ar-assets.mjs", "public/ar/physical-assets.mjs", "deploy/setup-server.sh", "deploy/production.sh", "deploy/docker-compose.vps.yml", "deploy/verify-production.mjs", ".env.example", "deploy/.env.production.example", "data/.gitkeep", "src/app.ts", "public/logo.png"]) put(path, "fixture");
  git("add", ".");
  git("commit", "-qm", "Fixture source");
  return { root, git, put, run: (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" }) };
}

// Inspect central-directory entry names without relying on unzip or Python.
function zipNames(bytes) {
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, "ZIP end directory");
  const count = bytes.readUInt16LE(end + 10);
  let pos = bytes.readUInt32LE(end + 16);
  const result = [];
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
    const n = bytes.readUInt16LE(pos + 28), extra = bytes.readUInt16LE(pos + 30), comment = bytes.readUInt16LE(pos + 32);
    result.push(bytes.subarray(pos + 46, pos + 46 + n).toString("utf8"));
    pos += 46 + n + extra + comment;
  }
  return result;
}

test("release archives committed source only and emits matching SHA-256", t => {
  const f = fixture(t);
  f.put(".env", "private");
  f.put("public/uploads/customer.jpg", "private");
  f.put("public/ar/assets/model.onnx", "generated");
  f.put("src/app.ts", "uncommitted");
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Uncommitted changes are excluded/);
  const dir = join(f.root, "dist/releases");
  const files = readdirSync(dir);
  const zip = files.find(name => name.endsWith(".zip"));
  assert.ok(zip);
  const data = readFileSync(join(dir, zip));
  const names = zipNames(data).map(name => name.slice(name.indexOf("/") + 1));
  for (const path of ["src/app.ts", ".env.example", "deploy/.env.production.example", "public/logo.png", "package-lock.json", "Dockerfile", "deploy/setup-server.sh", "scripts/postinstall.mjs", "scripts/prepare-ar-assets.mjs", "public/ar/physical-assets.mjs", "deploy/docker-compose.vps.yml", "deploy/verify-production.mjs"]) assert.ok(names.includes(path), path);
  for (const path of [".env", "public/uploads/customer.jpg", "public/ar/assets/model.onnx"]) assert.ok(!names.includes(path), path);
  const sum = createHash("sha256").update(data).digest("hex");
  assert.equal(readFileSync(join(dir, zip + ".sha256"), "utf8"), sum + "  " + zip + "\n");
});

test("release refuses a committed private registry or env, even when Git tracks them", t => {
  const f = fixture(t);
  f.put("data/ar-artworks.json", "{}");
  f.put("deploy/.env", "private");
  f.git("add", ".");
  f.git("commit", "-qm", "Prohibited data");
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /data\/ar-artworks\.json/);
  assert.match(result.stderr, /deploy\/\.env/);
});

test("release accepts explicit historical tags and rejects invalid refs", t => {
  const f = fixture(t);
  f.git("tag", "v-test");
  f.put("data/cms-store.json", "{}");
  f.git("add", ".");
  f.git("commit", "-qm", "Prohibited state");
  assert.equal(f.run("v-test").status, 0);
  assert.notEqual(f.run("not-a-real-ref").status, 0);
});
