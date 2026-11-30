import test from "node:test";
import assert from "node:assert/strict";
import { applySimilarity, fitSimilarity, projectRelativePose, solveRelativePose, solveTrackedFrontal, predictAnchorPoint, type RelativePose } from "./physical-pose.ts";

const samples=Array.from({length:20},(_,i)=>({x:(i%4-1.5)*0.22,y:(Math.floor(i/4)-2)*0.31}));
const frontal:RelativePose={translation:[0.16,-0.22,2.8],right:[1,0,0],down:[0,1,0],normal:[0,0,1],kind:"frontal"};

test("same-view pose recovers relative depth, x/y translation and stable orientation",()=>{
  for(const depth of [1.3,2.8,5]){
    const expected:RelativePose={...frontal,translation:[0.16,-0.22,depth]};
    const pairs=samples.map(from=>({from,to:projectRelativePose(from,expected)!}));
    const solved=solveRelativePose(pairs);
    assert.ok(solved);
    assert.equal(solved.kind,"frontal");
    solved.translation.forEach((v,i)=>assert.ok(Math.abs(v-expected.translation[i])<1e-7));
  }
});

test("small supported perspective rotation estimates tilt and reprojection",()=>{
  const yaw=0.40, pitch=0.18, cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const expected:RelativePose={translation:[0.05,0.03,1.8],right:[cy,0,-sy],down:[sy*sp,cp,cy*sp],normal:[sy*cp,-sp,cy*cp],kind:"perspective"};
  const pairs=samples.map(from=>({from,to:projectRelativePose(from,expected)!}));
  const solved=solveRelativePose(pairs);
  assert.ok(solved);
  assert.equal(solved.kind,"perspective");
  assert.ok(Math.abs(solved.translation[2]-1.8)<1e-6);
  for(const p of pairs){const projected=projectRelativePose(p.from,solved)!;assert.ok(Math.hypot(projected.x-p.to.x,projected.y-p.to.y)<1e-6);}
});

test("unreliable correspondences and degenerate coverage fail closed",()=>{
  assert.equal(solveRelativePose(samples.slice(0,3).map(from=>({from,to:from}))),null);
  assert.equal(solveRelativePose(samples.map(from=>({from:{x:0,y:from.y},to:from}))),null);
  assert.equal(solveRelativePose(samples.map((from,i)=>({from,to:{x:Math.sin(i*9),y:Math.cos(i*7)}}))),null);
});

test("patch motion recovers translation, scale, and roll together",()=>{
  const expected={a:0.94,b:0.12,tx:0.04,ty:-0.03};
  const fit=fitSimilarity(samples.map(from=>({from,to:applySimilarity(from,expected)})));
  assert.ok(fit);
  for(const key of ["a","b","tx","ty"] as const)assert.ok(Math.abs(fit[key]-expected[key])<1e-8);
});


test("keyframe search prediction follows the observed center, roll and scale",()=>{
  const anchor={x:.5,y:.5,width:.4,angle:0};
  const hint={x:.6,y:.4,width:.5,angle:Math.PI/2};
  const p=predictAnchorPoint({x:.6,y:.5},anchor,hint);
  assert.ok(Math.abs(p.x-.6)<1e-8);
  assert.ok(Math.abs(p.y-.525)<1e-8);
});

test("tracked frontal prior accepts sparse measured points, rejects unrelated and collinear points",()=>{
  const points=[{x:-.06,y:-.3},{x:.06,y:-.3},{x:-.06,y:.3},{x:.06,y:.3}];
  const center=projectRelativePose({x:0,y:0},frontal)!;
  const right=projectRelativePose({x:1,y:0},frontal)!;
  const pairs=points.map(from=>({from,to:projectRelativePose(from,frontal)!}));
  assert.equal(solveRelativePose(pairs),null);
  const solved=solveTrackedFrontal(center,right,pairs);
  assert.ok(solved);
  solved.translation.forEach((v,i)=>assert.ok(Math.abs(v-frontal.translation[i])<1e-7));
  assert.equal(solveTrackedFrontal(center,right,pairs.slice(0,3)),null);
  assert.equal(solveTrackedFrontal(center,right,pairs.map(p=>({...p,to:{x:p.to.x+.15,y:p.to.y}}))),null);
  assert.equal(solveTrackedFrontal(center,right,points.map((_,i)=>({from:{x:i*.05,y:i*.1},to:center}))),null);
});
