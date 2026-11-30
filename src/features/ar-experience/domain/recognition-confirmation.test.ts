import test from "node:test";
import assert from "node:assert/strict";
import { confirmsCandidate, retryCandidate, retryTrackedCrop } from "./recognition-confirmation.ts";
const a={index:1,x:.5,y:.5,width:.3};
test("confirmation requires two recent geometrically consistent neural matches",()=>{
  assert.ok(confirmsCandidate(a,{...a,x:.54},2000));
  assert.equal(confirmsCandidate(a,{...a,index:2},2000),false);
  assert.equal(confirmsCandidate(a,{...a,x:.8},2000),false);
  assert.equal(confirmsCandidate(a,{...a,width:.6},2000),false);
  assert.equal(confirmsCandidate(a,a,5500),false);
});
test("one stationary miss can retry the same crop but cannot confirm a product",()=>{
  assert.ok(retryCandidate(2000,0,true,"no_geometric_match"));
  assert.equal(retryCandidate(2000,1,true,"no_geometric_match"),false);
  assert.equal(retryCandidate(2000,0,false,"no_geometric_match"),false);
  assert.equal(retryCandidate(2000,0,true,"ambiguous_catalog"),false);
  assert.equal(retryCandidate(5500,0,true,"low_score"),false);
});


test("active tracking retries a crop only once with fresh visible local pose",()=>{
  assert.ok(retryTrackedCrop(125,0,false,"no_geometric_match"));
  assert.equal(retryTrackedCrop(125,1,false,"no_geometric_match"),false);
  assert.equal(retryTrackedCrop(351,0,false,"low_score"),false);
  assert.equal(retryTrackedCrop(125,0,true,"low_score"),false);
  assert.equal(retryTrackedCrop(125,0,false,"ambiguous_catalog"),false);
});
