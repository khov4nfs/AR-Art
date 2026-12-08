import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packedAlphaFilter } from "../src/features/artwork/domain/video-background.ts";
const ffmpeg=process.env.AR_ART_FFMPEG_PATH || (existsSync("bin/ffmpeg")?"./bin/ffmpeg":"ffmpeg");
const dir=await mkdtemp(join(tmpdir(),"everie-video-test-"));
const run=(args,input)=>execFileSync(ffmpeg,["-hide_banner","-loglevel","error","-nostdin","-y",...args],{input,timeout:20000,maxBuffer:2*1024*1024});
const input=join(dir,"source.mp4"), transparent=join(dir,"source.mov"),output=join(dir,"packed.mp4");
function pack(source){
  run(["-filter_complex_threads","1","-threads","2","-i",source,"-an","-filter_complex",packedAlphaFilter(),"-map","[v]","-c:v","libx264","-threads","2","-pix_fmt","yuv420p",output]);
  const rgb=run(["-threads","1","-i",output,"-frames:v","1","-filter_threads","1","-vf","format=rgb24","-f","rawvideo","pipe:1"]);
  assert.equal(rgb.length,320*240*3);
  return (x,y)=>rgb.subarray((y*320+x)*3,(y*320+x)*3+3);
}
try {
  run(["-f","lavfi","-i","color=black:s=160x240:r=24:d=1","-vf","drawbox=x=50:y=50:w=60:h=140:color=yellow:t=fill","-c:v","libx264","-threads","2","-pix_fmt","yuv420p",input]);
  const opaque=pack(input);
  assert.ok(Math.max(...opaque(10,10))<15,"black color must remain black");
  assert.ok(Math.min(...opaque(170,10))>240,"black background must remain opaque");
  assert.ok(Math.min(...opaque(240,100))>240,"subject must remain opaque");
  // Real source alpha, including opaque black pixels and partial transparency.
  const rgba=Buffer.alloc(160*240*4);
  for(let y=0;y<240;y++)for(let x=0;x<160;x++){
    const i=(y*160+x)*4;
    if(x>=40&&x<80)rgba[i+3]=255;
    if(x>=80&&x<120){rgba[i]=220;rgba[i+1]=120;rgba[i+3]=128;}
  }
  run(["-f","rawvideo","-pixel_format","rgba","-video_size","160x240","-framerate","24","-i","pipe:0","-frames:v","1","-c:v","prores_ks","-profile:v","4","-pix_fmt","yuva444p10le","-threads","2",transparent],rgba);
  const alpha=pack(transparent);
  assert.ok(Math.max(...alpha(170,100))<15,"source transparent pixels must remain transparent");
  assert.ok(Math.min(...alpha(220,100))>240,"source opaque black pixels must remain opaque");
  assert.ok(Math.max(...alpha(60,100))<15,"opaque black foreground must remain black");
  assert.ok(alpha(260,100).every(v=>v>=110&&v<=145),"partial source alpha must remain partial");
  console.log("FFmpeg preserves opaque background and original MOV alpha");
} finally {await rm(dir,{recursive:true,force:true});}
