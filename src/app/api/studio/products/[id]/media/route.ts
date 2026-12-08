import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { NextResponse } from "next/server";
import { isAdminRole } from "@/lib/adminSession";
import { clientIp, rateLimit } from "@/lib/server/security";
import { getRequestUser } from "@/features/auth/infrastructure/local/request-user";
import { studioProductSchema } from "@/features/studio/domain/studio-product-schema";
import { ARTWORK_UPLOAD_MAX_FILE_SIZE as MAX } from "@/features/artwork/domain/artwork-create-form-schema";
import { EVERIE_MVP_MAX_PRODUCTS, type Artwork } from "@/features/artwork/domain/artwork";
import { applyMediaRevision, artworkMediaVersion } from "@/features/artwork/domain/media-revision";
import { readArData, updateArData } from "@/features/artwork/infrastructure/local/ar-data";
import { AR_MEDIA_ID_PATTERN, matchesArMediaHeader } from "@/features/artwork/infrastructure/local/ar-media-path";
import { arMediaDiskPath, LocalArtworkStorage } from "@/features/artwork/infrastructure/local/local-artwork-storage";
import { computeArMediaSha256, computeSha256 } from "@/features/artwork/infrastructure/local/target-hash";

export const runtime = "nodejs";
const run = promisify(execFile);
const LIMIT = MAX * 3 + 64 * 1024;
class MediaError extends Error {
  constructor(message:string, readonly status=400){ super(message); }
}
function fail(message:string,status=400):never { throw new MediaError(message,status); }
async function readForm(request:Request) {
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data;")) fail("Expected multipart media upload.",415);
  if (!request.body || Number(request.headers.get("content-length")??0)>LIMIT) fail("Media upload too large.",413);
  const reader=request.body.getReader(), chunks:Uint8Array[]=[];
  let size=0;
  while(true){
    const {done,value}=await reader.read();if(done)break;
    size+=value.byteLength;
    if(size>LIMIT){await reader.cancel().catch(()=>{});fail("Media upload too large.",413);}
    chunks.push(value);
  }
  try { return await new Response(new Uint8Array(Buffer.concat(chunks,size)),{headers:{"content-type":request.headers.get("content-type")!}}).formData(); }
  catch { return fail("Invalid media upload."); }
}
async function fileBytes(form:FormData,key:string,mediaPath:string){
  const value=form.get(key);
  if(value===null)return null;
  if(!(value instanceof File)||!value.size||value.size>MAX)fail("Each prepared media file must be 6 MB or smaller.",413);
  const bytes=Buffer.from(await value.arrayBuffer());
  if(!matchesArMediaHeader(mediaPath,bytes))fail("Invalid media file header.",415);
  return bytes;
}
async function pngInfo(bytes:Buffer, mask=false) {
  try {
    const image=sharp(bytes,{limitInputPixels:2_000_000});
    const meta=await image.metadata();
    if(meta.format!=="png"||!meta.width||!meta.height||Math.max(meta.width,meta.height)>1024|| (mask&&!meta.hasAlpha))fail("Invalid prepared image.");
    // Force full decoding. The foreground must contain visible object pixels
    // and transparent pixels, not simply a malformed/empty RGBA file.
    if(mask){
      const raw=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer();
      let visible=0,transparent=0;
      for(let i=3;i<raw.length;i+=4){if(raw[i]>=192)visible++;if(raw[i]<=32)transparent++;}
      if(visible<raw.length/4*.015||transparent<raw.length/4*.01)fail("Foreground mask is empty or has no transparent background.");
    } else await image.raw().toBuffer();
    return {width:meta.width,height:meta.height};
  } catch(error) { if(error instanceof MediaError)throw error; return fail("Cannot decode prepared image.",422); }
}
async function packedVideoAspect(file:string){
  const probe=process.env.AR_ART_FFPROBE_PATH||"ffprobe";
  try{
    const r=await run(probe,["-v","error","-select_streams","v:0","-show_entries","stream=codec_name,width,height,pix_fmt:format=duration","-of","json",file],{timeout:12000,maxBuffer:64*1024});
    const result=JSON.parse(r.stdout) as {streams?:{codec_name?:string;width?:number;height?:number;pix_fmt?:string}[];format?:{duration?:string}};
    const v=result.streams?.[0],w=v?.width??0,h=v?.height??0,d=Number(result.format?.duration);
    if(v?.codec_name!=="h264"||v.pix_fmt!=="yuv420p"||w<4||w>1920||w%4||h<2||h>1920||h%2||!Number.isFinite(d)||d<=0||d>61)fail("Expected a prepared H.264 AR alpha MP4.",422);
    return w/2/h;
  }catch(error){if(error instanceof MediaError)throw error;return fail("Cannot verify prepared video on the server.",422);}
}
const assets=(a:Artwork)=>new Set([a.targetImagePath,a.targetFilePath,a.arConfig.foregroundPath,a.overlayPath,...(a.arConfig.additionalTargets??[]).flatMap(r=>[r.imagePath,r.foregroundPath]),...(a.arConfig.layers??[]).map(l=>l.assetPath)].filter((p):p is string=>Boolean(p)));
export async function PATCH(request:Request,context:{params:Promise<{id:string}>}){
  let directory:string|undefined;
  let committed=false;
  try{
    const user=await getRequestUser(request);
    if(!user)return NextResponse.json({error:"Authentication required."},{status:401});
    const {id}=await context.params;
    if(!AR_MEDIA_ID_PATTERN.test(id))fail("Product not found.",404);
    const admin=isAdminRole(user.role);
    const existing=(await readArData()).artworks.find(a=>a.id===id);
    if(!existing||(!admin&&existing.ownerId!==user.id))return NextResponse.json({error:"Product not found."},{status:404});
    const retry=rateLimit("ar-media-edit:"+user.id+":"+clientIp(request.headers),30,60*60*1000);
    if(retry)return NextResponse.json({error:"Upload limit exceeded."},{status:429,headers:{"Retry-After":String(retry)}});
    const form=await readForm(request);
    const raw=form.get("details"), expected=form.get("expected");
    if(typeof raw!=="string"||typeof expected!=="string")fail("Missing product details.");
    let details:unknown;
    try{details=JSON.parse(raw);}catch{return fail("Invalid product details.");}
    const parsed=studioProductSchema.safeParse(details);
    if(!parsed.success)fail(parsed.error.issues[0]?.message??"Invalid product details.");
    if(expected!==artworkMediaVersion(existing))fail("Product changed. Reload before editing.",409);
    const prefix=id+"/revisions/"+randomUUID().replaceAll("-","");
    const targetPath=prefix+"/target.png",maskPath=prefix+"/foreground.png",videoPath=prefix+"/overlay.mp4";
    const [target,mask,video]=await Promise.all([fileBytes(form,"target",targetPath),fileBytes(form,"foreground",maskPath),fileBytes(form,"video",videoPath)]);
    if(Boolean(target)!==Boolean(mask)||(!target&&!video))fail("Choose media to replace; a new scan image requires its foreground mask.");
    let targetInfo:{path:string;foreground:string;hash:string;aspect:number}|undefined;
    if(target&&mask){
      const a=await pngInfo(target),b=await pngInfo(mask,true);
      if(Math.abs(a.width/a.height-b.width/b.height)>.005)fail("Foreground and scan image dimensions do not align.");
      targetInfo={path:targetPath,foreground:maskPath,hash:computeSha256(target),aspect:a.width/a.height};
    }
    const dest=arMediaDiskPath(targetPath);
    await fs.mkdir(path.dirname(path.dirname(dest)),{recursive:true});
    directory=path.dirname(dest);
    await fs.mkdir(directory,{mode:0o755});
    if(target&&mask){
      await fs.writeFile(dest,target,{flag:"wx",mode:0o644});
      await fs.writeFile(arMediaDiskPath(maskPath),mask,{flag:"wx",mode:0o644});
    }
    let videoInfo:{path:string;aspect:number;id:string}|undefined;
    if(video){
      const videoDisk=arMediaDiskPath(videoPath);
      await fs.writeFile(videoDisk,video,{flag:"wx",mode:0o644});
      videoInfo={path:videoPath,aspect:await packedVideoAspect(videoDisk),id:randomUUID()};
    }
    const storage=new LocalArtworkStorage();
    const updated=await updateArData(async data=>{
      const index=data.artworks.findIndex(a=>a.id===id);
      const current=data.artworks[index];
      if(!current||(!admin&&current.ownerId!==user.id))fail("Product not found.",404);
      if(artworkMediaVersion(current)!==expected)fail("Product changed. Reload before editing.",409);
      if(targetInfo){
        for(const other of data.artworks){
          if(other.id===id)continue;
          for(const reference of [{imagePath:other.targetImagePath,imageHash:other.targetImageHash},...(other.arConfig.additionalTargets??[])]){
            if((await computeArMediaSha256(reference.imagePath)??reference.imageHash)===targetInfo.hash)
              fail("This target image is already used by another AR artwork.",409);
          }
        }
      }
      if(targetInfo){
        for(const reference of current.arConfig.additionalTargets??[]){
          if((await computeArMediaSha256(reference.imagePath)??reference.imageHash)===targetInfo.hash)
            fail("Each scan image must be distinct.",409);
        }
      }
      const next=applyMediaRevision(current,{target:targetInfo,video:videoInfo});
      const values=parsed.data;
      if(values.status==="published"&&current.status!=="published"&&data.artworks.filter(a=>a.status==="published").length>=EVERIE_MVP_MAX_PRODUCTS)fail("Published product limit reached.",409);
      Object.assign(next,values,{publishedAt:values.status==="published"?(current.publishedAt??new Date().toISOString()):null});
      if(next.status==="published")await storage.assertAssetsExist(next);
      data.artworks[index]=next;
      return next;
    });
    committed=true;
    // Old immutable URLs remain valid until the registry commits. Afterwards,
    // retire only the old files no longer referenced by this product.
    const retained=assets(updated);
    const obsolete=[...assets(existing)].filter(p=>p.startsWith(id+"/")&&!retained.has(p));
    if(targetInfo&&!existing.arConfig.foregroundPath)obsolete.push(id+"/foreground.png");
    for(const old of obsolete){try{await fs.rm(arMediaDiskPath(old),{force:true});}catch{console.warn("Could not retire replaced AR media.");}}
    return NextResponse.json({product:{...updated,...storage.getPublicUrls(updated)}});
  }catch(error){
    if(error instanceof MediaError)return NextResponse.json({error:error.message},{status:error.status});
    console.error("AR media replacement failed:",error instanceof Error?error.message:"unknown error");
    return NextResponse.json({error:"Unable to update product media."},{status:500});
  }finally{
    if(directory&&!committed)await fs.rm(directory,{recursive:true,force:true}).catch(()=>{});
  }
}
