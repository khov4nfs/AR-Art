import test from "node:test";
import assert from "node:assert/strict";
import { visibleVideoRect, scanWindows, projectScanPoint, projectScanPose, stationaryMatch } from "./scan-window.ts";
const near = (actual:number, expected:number) => assert.ok(Math.abs(actual-expected)<1e-8, actual+" != "+expected);
test("portrait viewport excludes invisible landscape sensor pixels", () => {
  const visible=visibleVideoRect({left:-300,top:0,width:1000,height:800},{left:0,top:0,width:400,height:800});
  assert.deepEqual(visible,{x:.3,y:0,w:.39999999999999997,h:1});
  const window=scanWindows(visible)[0];
  near(window.w,.288); near(window.h,.72);
  near(window.x+window.w/2,.5);
});
test("zoomed DINO points and pose map to original full-frame coordinates without shifting the reference", () => {
  const crop={x:.3,y:.14,w:.4,h:.72};
  const input={x:.13,y:0,w:.74,h:1}, full={x:0,y:.125,w:1,h:.75};
  // Use physically consistent letterbox dimensions for a 4:3 source.
  input.w=crop.w/(crop.h*.75); input.x=(1-input.w)/2;
  const center=projectScanPoint({x:.5,y:.5},crop,input,full);
  near(center.x,.5); near(center.y,.5);
  const pose={x:.5,y:.5,width:.5,points:[{x:.5,y:.5}],pairs:[{from:{x:.2,y:.3},to:{x:.5,y:.5}}]};
  const result=projectScanPose(pose,crop,input,full);
  near(result.width,.27); assert.deepEqual(result.pairs[0].from,pose.pairs[0].from);
  near(result.pairs[0].to.x,.5); near(result.pairs[0].to.y,.5);
});
test("stationary gate accepts unchanged textured pixels but rejects erased or changed object", () => {
  const side=64;
  const before=Uint8Array.from({length:side*side},(_,i)=>(i%2)*120+30);
  const after=before.slice(), points=[{x:.25,y:.25},{x:.5,y:.25},{x:.25,y:.5},{x:.5,y:.5},{x:.7,y:.7}];
  assert.ok(stationaryMatch(before,after,side,points));
  assert.equal(stationaryMatch(before,new Uint8Array(side*side).fill(90),side,points),false);
  assert.equal(stationaryMatch(new Uint8Array(side*side),new Uint8Array(side*side),side,points),false);
});
