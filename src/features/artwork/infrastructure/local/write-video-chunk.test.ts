import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeVideoChunk } from "./write-video-chunk.ts";

test("lost chunk response can be retried without duplicating or overwriting bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-chunk-test-"));
  const file = await open(join(dir, "source"), "w+");
  try {
    assert.equal(await writeVideoChunk(file, 0, Buffer.from("abcd")), "written");
    assert.equal(await writeVideoChunk(file, 4, Buffer.from("efgh")), "written");
    assert.equal(await writeVideoChunk(file, 0, Buffer.from("abcd")), "replayed");
    assert.equal(await writeVideoChunk(file, 0, Buffer.from("xxxx")), "conflict");
    assert.equal(await writeVideoChunk(file, 12, Buffer.from("ijkl")), "conflict");
    assert.equal((await file.stat()).size, 8);
    assert.equal((await file.readFile()).toString(), "abcdefgh");
  } finally {
    await file.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("matching interrupted partial write is repaired without accepting changed bytes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ar-chunk-test-"));
  const file = await open(join(dir, "source"), "w+");
  try {
    await file.write(Buffer.from("ab"), 0, 2, 0);
    assert.equal(await writeVideoChunk(file, 0, Buffer.from("zzcd")), "conflict");
    assert.equal((await file.stat()).size, 2);
    assert.equal(await writeVideoChunk(file, 0, Buffer.from("abcd")), "written");
    assert.equal((await file.readFile()).toString(), "abcd");
  } finally {
    await file.close();
    await rm(dir, { recursive: true, force: true });
  }
});
