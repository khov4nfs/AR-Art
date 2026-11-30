import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.AR_TEST_ORIGIN ?? "http://127.0.0.1:3199";
const browser = await chromium.launch({ headless:true });
try {
  const page = await browser.newPage();
  await page.goto(origin + "/ar", { waitUntil:"domcontentloaded" });
  const result = await page.evaluate(async () => {
    // Use synthetic, non-user pixels; exercise the actual installed q8 model,
    // worker transport, real WASM runtime and reference preprocessing.
    const side = 224;
    const frame = () => {
      const rgba = new Uint8ClampedArray(side*side*4);
      const alpha = new Uint8Array(side*side);
      for (let y=0;y<side;y++) for(let x=0;x<side;x++) {
        const i=y*side+x, inside=x>=45&&x<179&&y>=28&&y<196;
        alpha[i]=inside?255:0;
        rgba[i*4]=inside?(x*3+y)%256:128;
        rgba[i*4+1]=inside?(y*4)%256:128;
        rgba[i*4+2]=inside?90:128;
        rgba[i*4+3]=255;
      }
      return {rgba:rgba.buffer,alpha:alpha.buffer,originalRgba:rgba.slice().buffer,rect:{x:0,y:0,w:1,h:1}};
    };
    const worker=new Worker("/ar/physical-worker.mjs",{type:"module"});
    const stages=[];
    function request(id,kind,input) {
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error("Model timeout: "+stages.join(","))),150000);
        worker.onerror=event=>{clearTimeout(timer);reject(new Error(event.message || "worker failed"));};
        worker.onmessage=({data})=>{
          if(data.kind==="progress"){stages.push(data.stage);return;}
          if(data.id!==id)return;
          clearTimeout(timer);resolve(data);
        };
        worker.postMessage({id,kind,index:0,frame:input});
      });
    }
    try {
      const first=await request(1,"reference",frame());
      if(!first.ok)throw new Error(first.error);
      const scan=await request(2,"scan",frame());
      if(!scan.ok)throw new Error(scan.error);
      return {stages,first,scan};
    } finally { worker.terminate(); }
  });
  assert.ok(result.stages.includes("model_ready"),JSON.stringify(result.stages));
  assert.equal(result.first.diagnostics.accepted,true);
  assert.ok(result.first.diagnostics.referencePatches>=8);
  assert.equal(result.scan.ok,true);
  console.log("Actual browser DINO WASM cold start and inference passed",JSON.stringify({stages:result.stages,referenceMs:result.first.diagnostics.ms,scanMs:result.scan.diagnostics.ms}));
} finally { await browser.close(); }
