import test from "node:test";
import assert from "node:assert/strict";
import {blackMatteFrame,classifyBlackMatteFrame,blackMatteSequence,videoAlphaFilter,videoHasAlpha} from "./video-background.ts";
const side=32;
function frame(){return new Uint8Array(side*side*3);}
function rect(rgb:Uint8Array,x:number,y:number,w:number,h:number,color:number){
  for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)rgb.fill(color,(j*side+i)*3,(j*side+i)*3+3);
}
test("black matte survives moving bright objects touching corners and ignores black transitions",()=>{
  const a=frame();
  rect(a,10,7,12,18,220);rect(a,0,0,5,5,235);rect(a,27,27,5,5,235);
  const b=frame();
  rect(b,10,7,12,18,220);rect(b,27,0,5,5,235);rect(b,0,27,5,5,235);
  assert.equal(classifyBlackMatteFrame(a),"matte");assert.ok(blackMatteFrame(b));
  assert.equal(classifyBlackMatteFrame(frame()),"blank");
  assert.ok(blackMatteSequence(["matte","matte","blank","blank"]));
  assert.equal(blackMatteSequence(["blank","blank"]),false);
  assert.equal(blackMatteSequence(["matte","blank"]),false);
  assert.equal(blackMatteSequence(["matte","matte","other"]),false);
});
test("reject letterbox, bright background, interior dark subject and invalid samples",()=>{
  const bars=frame();rect(bars,0,7,32,18,200);
  assert.equal(blackMatteFrame(bars),false);
  const interior=frame();interior.fill(180);rect(interior,5,5,22,22,0);
  assert.equal(blackMatteFrame(interior),false);
  assert.equal(blackMatteFrame(new Uint8Array(3)),false);
});
test("never key real alpha or explicit keep mode",()=>{
  assert.match(videoAlphaFilter(false,"auto",true),/colorkey/);
  assert.equal(videoAlphaFilter(false,"auto",false),"");
  assert.equal(videoAlphaFilter(false,"keep",true),"");
  assert.equal(videoAlphaFilter(true,"black",true),"");
  assert.ok(videoHasAlpha("yuva444p12le",undefined));
  assert.ok(videoHasAlpha("yuv420p","1"));
  assert.equal(videoHasAlpha("yuv420p",undefined),false);
});
