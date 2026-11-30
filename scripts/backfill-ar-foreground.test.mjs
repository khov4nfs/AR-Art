import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp,mkdir,writeFile,readFile,rm,symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { legacyJobs, saveForeground } from "./backfill-ar-foreground.mjs";
const id="12345678-1234-4234-8234-123456789abc";
const image=Buffer.from("source bytes");
const digest=b=>createHash("sha256").update(b).digest("hex");
const png=Buffer.from("89504e470d0a1a0a0000","hex");
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"ar-backfill-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,"data"),{recursive:true});
  const dir=join(root,"public/uploads/ar",id);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"target.jpg"),image);
  const item={id,status:"published",targetImagePath:id+"/target.jpg",arConfig:{}};
  const registry=join(root,"data/ar-artworks.json");
  await writeFile(registry,JSON.stringify({schemaVersion:1,artworks:[item],collections:{}}));
  return {root,dir,registry,item};
}
test("prepare missing legacy references only; never rewrite registry or existing media",async t=>{
  const f=await fixture(t), before=await readFile(f.registry);
  const [job]=await legacyJobs(f.root);
  assert.ok(job);
  assert.equal(await saveForeground(job,digest(image),png),true);
  assert.equal(await saveForeground(job,digest(image),png),false);
  assert.deepEqual(await readFile(job.destination),png);
  assert.deepEqual(await readFile(f.registry),before);
  assert.deepEqual(await legacyJobs(f.root),[]);
});
test("reject changed source, unsafe paths and symlinked target",async t=>{
  const f=await fixture(t);
  const [job]=await legacyJobs(f.root);
  await assert.rejects(saveForeground(job,digest(Buffer.from("different")),png),/changed/);
  await rm(job.source);
  await symlink(f.registry,job.source);
  assert.deepEqual(await legacyJobs(f.root),[]);
  await writeFile(f.registry,JSON.stringify({schemaVersion:1,artworks:[{...f.item,targetImagePath:"../target.jpg"}]}));
  assert.deepEqual(await legacyJobs(f.root),[]);
});
