#!/usr/bin/env node
// Offline maintenance for published legacy references. No registry mutation,
// no uploads to third parties, no browser access to private data or the app.
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readFile, lstat, realpath, writeFile, link, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_RELEASE, REQUIRED_FILES } from "../public/ar/physical-assets.mjs";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const TARGET = /^target\.(jpg|jpeg|png|webp|heic|heif)$/i;
const MAX_BYTES = 6 * 1024 * 1024;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const types = {".mjs":"text/javascript",".js":"text/javascript",".json":"application/json",".wasm":"application/wasm",".onnx":"application/octet-stream"};

async function statOrNull(path) {
  try { return await lstat(path); } catch (e) { if(e.code==="ENOENT") return null; throw e; }
}

export async function legacyJobs(root, { dataDir = join(root,"data"), uploadDir = join(root,"public/uploads") } = {}) {
  let registry;
  try { registry = JSON.parse(await readFile(join(dataDir,"ar-artworks.json"),"utf8")); }
  catch(e) { if(e.code==="ENOENT") return []; throw e; }
  if(registry?.schemaVersion!==1 || !Array.isArray(registry.artworks)) throw new Error("Unrecognized AR registry.");
  const media=join(uploadDir,"ar");
  const jobs=[];
  for(const artwork of registry.artworks) {
    if(artwork.status!=="published" || artwork.arConfig?.foregroundPath) continue;
    const id=artwork.id;
    const parts=typeof artwork.targetImagePath==="string" ? artwork.targetImagePath.split("/") : [];
    if(typeof id!=="string" || !UUID.test(id) || parts.length!==2 || parts[0]!==id || !TARGET.test(parts[1])) continue;
    const dir=join(media,id);
    const source=join(dir,parts[1]), destination=join(dir,"foreground.png");
    const dirInfo=await statOrNull(dir), sourceInfo=await statOrNull(source);
    if(!dirInfo?.isDirectory() || !sourceInfo?.isFile() || sourceInfo.size<1 || sourceInfo.size>MAX_BYTES) continue;
    if(await realpath(dir)!==join(await realpath(media),id)) continue;
    if(await statOrNull(destination)) continue; // never overwrite existing media
    jobs.push({id,source,destination});
  }
  return jobs;
}

export async function saveForeground(job, sourceHash, png) {
  if(png.length<8 || png.length>MAX_BYTES || png.subarray(0,8).toString("hex")!=="89504e470d0a1a0a") throw new Error("Invalid foreground PNG.");
  // Check the original photo did not change while inference ran.
  if(hash(await readFile(job.source))!==sourceHash) throw new Error("Reference changed during preparation.");
  const temp=join(dirname(job.destination),".foreground-"+randomUUID()+".tmp");
  try {
    await writeFile(temp,png,{flag:"wx",mode:0o644});
    try { await link(temp,job.destination); }
    catch(e) { if(e.code==="EEXIST") return false; throw e; }
    return true;
  } finally { await unlink(temp).catch(()=>{}); }
}

async function assetServer(root) {
  const files=new Set(["segment-foreground-worker.mjs","physical-assets.mjs","foreground-mask.mjs","low-memory-runtime.mjs",
    ...REQUIRED_FILES.map(p=>"assets/"+ASSET_RELEASE+"/"+p)]);
  const server=createServer((req,res)=>{
    if(req.url==="/" && req.method==="GET") { res.writeHead(200,{"Content-Type":"text/html"});res.end("<!doctype html><title>Offline AR preprocessing</title>");return; }
    const path=req.url?.split("?")[0]?.replace(/^\/ar\//,"");
    if(req.method!=="GET" || !files.has(path)) {res.writeHead(404);res.end();return;}
    const stream=createReadStream(join(root,"public/ar",path));
    stream.on("error",()=>{if(!res.headersSent)res.writeHead(404);res.end();});
    stream.on("open",()=>{res.writeHead(200,{"Content-Type":types[extname(path)]??"application/octet-stream"});stream.pipe(res);});
    res.on("close",()=>stream.destroy());
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  return {server,origin:"http://127.0.0.1:"+server.address().port};
}

async function prepare(root,jobs) {
  const [{chromium},{default:sharp}]=await Promise.all([import("playwright"),import("sharp")]);
  const {server,origin}=await assetServer(root);
  let browser;
  let failures=0;
  try {
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext();
    await context.route("**/*",route=>route.request().url().startsWith(origin+"/")?route.continue():route.abort());
    const page=await context.newPage();
    await page.goto(origin);
    for(const job of jobs) {
      try {
        const source=await readFile(job.source);
        const {data,info}=await sharp(source,{limitInputPixels:20_000_000}).rotate()
          .resize({width:512,height:512,fit:"inside",withoutEnlargement:true}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
        const pixels=Buffer.from(data);
        let transparent=0,visible=0;
        for(let i=3;i<pixels.length;i+=4) {if(pixels[i]<=32)transparent++;if(pixels[i]>=192)visible++;}
        const count=info.width*info.height;
        if(!(transparent/count>=.08 && visible/count>=.015)) {
          const alpha=await page.evaluate(async ({rgba,width,height})=>{
            const bytes=Uint8ClampedArray.from(atob(rgba),c=>c.charCodeAt(0));
            const worker=new Worker("/ar/segment-foreground-worker.mjs",{type:"module"});
            try {
              return await new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>reject(new Error("SAM timed out")),120000);
                worker.onmessage=({data})=>{
                  if(data.kind==="progress")return;
                  clearTimeout(timer);
                  if(!data.ok)reject(new Error(data.error));
                  else resolve(Array.from(new Uint8Array(data.alpha)));
                };
                worker.onerror=e=>{clearTimeout(timer);reject(new Error(e.message||"SAM worker failed"));};
                worker.postMessage({width,height,rgba:bytes.buffer},[bytes.buffer]);
              });
            } finally {worker.terminate();}
          },{rgba:pixels.toString("base64"),width:info.width,height:info.height});
          if(alpha.length!==count)throw new Error("Invalid mask dimensions.");
          for(let i=0;i<count;i++)pixels[i*4+3]=alpha[i];
        }
        const png=await sharp(pixels,{raw:{width:info.width,height:info.height,channels:4}}).png().toBuffer();
        const created=await saveForeground(job,hash(source),png);
        console.log("[ar:foreground]",job.id,created?"prepared":"already exists");
      } catch(e) {failures++;console.warn("[ar:foreground]",job.id,e.message);}
    }
  } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
  if(failures) throw new Error(failures+" legacy reference(s) not prepared; scanner fallback remains available.");
}
async function main() {
  const root=fileURLToPath(new URL("../",import.meta.url));
  const args=process.argv.slice(2);
  if(args.length && (args.length!==1 || args[0]!=="--check"))throw new Error("Usage: npm run ar:foreground -- [--check]");
  const jobs=await legacyJobs(root);
  if(args[0]==="--check"){console.log(jobs.length);return;}
  if(!jobs.length){console.log("[ar:foreground] No missing legacy masks.");return;}
  await prepare(root,jobs);
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error("[ar:foreground]",e.message);process.exitCode=1;});
