import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyBlackMatteFrame, blackMatteSequence, videoAlphaFilter, packedAlphaFilter } from "../src/features/artwork/domain/video-background.ts";
const ffmpeg=process.env.AR_ART_FFMPEG_PATH || (existsSync("bin/ffmpeg")?"./bin/ffmpeg":"ffmpeg");
const dir=await mkdtemp(join(tmpdir(),"everie-video-test-"));
const input=join(dir,"source.mp4"),output=join(dir,"packed.mp4");
const run=args=>execFileSync(ffmpeg,["-hide_banner","-loglevel","error","-nostdin","-y",...args],{timeout:20000,maxBuffer:2*1024*1024});
try {
  run(["-f","lavfi","-i","color=black:s=160x240:r=24:d=1","-vf","drawbox=x=50:y=50:w=60:h=140:color=yellow:t=fill,drawbox=x=0:y=0:w=30:h=45:color=white:t=fill,drawbox=x=130:y=195:w=30:h=45:color=white:t=fill","-c:v","libx264","-threads","2","-pix_fmt","yuv420p",input]);
  const sample=run(["-threads","1","-ss","0.5","-i",input,"-frames:v","1","-filter_threads","1","-vf","scale=32:32,format=rgb24","-f","rawvideo","pipe:1"]);
  const classification=classifyBlackMatteFrame(sample);
  assert.equal(classification,"matte");
  assert.ok(blackMatteSequence([classification,classification,"blank"]));
  run(["-filter_complex_threads","1","-threads","2","-i",input,"-an","-filter_complex",packedAlphaFilter(videoAlphaFilter(false,"auto",true)),"-map","[v]","-c:v","libx264","-threads","2","-pix_fmt","yuv420p",output]);
  const rgba=run(["-threads","1","-i",output,"-frames:v","1","-filter_threads","1","-vf","format=rgb24","-f","rawvideo","pipe:1"]);
  assert.equal(rgba.length,320*240*3);
  const pixel=(x,y)=>rgba.subarray((y*320+x)*3,(y*320+x)*3+3);
  assert.ok(Math.max(...pixel(170,10))<15,"black matte must be transparent");
  assert.ok(Math.min(...pixel(240,100))>240,"subject must be opaque");
  assert.ok(Math.min(...pixel(165,5))>240,"foreground touching corner must remain opaque");
  console.log("FFmpeg black matte preprocessing and packed alpha passed");
} finally {await rm(dir,{recursive:true,force:true});}
