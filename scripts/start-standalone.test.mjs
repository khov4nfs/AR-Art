import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareStandalone } from "./start-standalone.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "everie-standalone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of [".next/standalone/.next", ".next/static", "data", "public/ar/assets"]) await mkdir(join(root, dir), {recursive:true});
  await writeFile(join(root, ".next/standalone/server.js"), "// fixture");
  await writeFile(join(root, "data/cms-store.json"), "existing data");
  await writeFile(join(root, "public/ar/assets/model.onnx"), "model");
  return root;
}
test("standalone uses root data, new uploads, static files and AR model without copies", async t => {
  const root = await fixture(t);
  const server = await prepareStandalone(root);
  assert.equal(server, join(await realpath(root), ".next/standalone/server.js"));
  const standalone = join(root, ".next/standalone");
  for (const dir of ["data", "public", ".next/static"]) assert.equal(await realpath(join(standalone, dir)), await realpath(join(root, dir)));
  assert.equal(await readFile(join(standalone, "public/ar/assets/model.onnx"), "utf8"), "model");
  await writeFile(join(standalone, "public/uploads/ar/new.png"), "upload");
  assert.equal(await readFile(join(root, "public/uploads/ar/new.png"), "utf8"), "upload");
  await prepareStandalone(root);
  assert.equal(await readFile(join(root, "data/cms-store.json"), "utf8"), "existing data");
});
test("identical traced data is replaced by a link, conflicting runtime data is preserved", async t => {
  const root = await fixture(t);
  const copy = join(root, ".next/standalone/data");
  await mkdir(copy);
  await writeFile(join(copy, "cms-store.json"), "newer standalone data");
  await assert.rejects(prepareStandalone(root), /contains different data/);
  assert.equal(await readFile(join(copy, "cms-store.json"), "utf8"), "newer standalone data");
  assert.equal(await readFile(join(root, "data/cms-store.json"), "utf8"), "existing data");
  await writeFile(join(copy, "cms-store.json"), "existing data");
  await prepareStandalone(root);
  assert.equal((await lstat(copy)).isSymbolicLink(), true);
});
