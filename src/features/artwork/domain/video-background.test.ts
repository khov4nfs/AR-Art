import test from "node:test";
import assert from "node:assert/strict";
import {blackMatteFrame,videoAlphaFilter,videoHasAlpha} from "./video-background.ts";
test("auto black key requires dark neutral corners and never keys real alpha",()=>{
  const frame=new Uint8Array(32*32*3);
  assert.ok(blackMatteFrame(frame));
  frame.fill(220,0,12);
  assert.equal(blackMatteFrame(frame),false);
  assert.equal(blackMatteFrame(new Uint8Array(3)),false);
  assert.match(videoAlphaFilter(false,"auto",true),/colorkey/);
  assert.equal(videoAlphaFilter(false,"auto",false),"");
  assert.equal(videoAlphaFilter(false,"keep",true),"");
  assert.equal(videoAlphaFilter(true,"black",true),"");
  assert.ok(videoHasAlpha("yuva444p12le",undefined));
  assert.ok(videoHasAlpha("yuv420p","1"));
  assert.equal(videoHasAlpha("yuv420p",undefined),false);
});
