import test from "node:test";
import assert from "node:assert/strict";
import type { Artwork } from "./artwork";
import {applyMediaRevision,artworkMediaVersion} from "./media-revision.ts";
test("media replacement preserves identity, publishing state and unrelated layers",()=>{
  const a:Artwork={id:"id",ownerId:"owner",slug:"slug",title:"name",artistName:"artist",description:"",status:"published",
    targetImagePath:"old",targetFilePath:"legacy",overlayPath:"old.mov",overlayType:"video",overlayAspectRatio:1,arMode:"transparent_motion",arConfig:{},createdAt:"old",publishedAt:"old"};
  const b=applyMediaRevision(a,{target:{path:"new",foreground:"mask",hash:"hash",aspect:.75},video:{path:"new.mp4",aspect:.75,id:"v"}});
  assert.equal(b.id,a.id);assert.equal(b.slug,a.slug);assert.equal(b.publishedAt,a.publishedAt);
  assert.equal(b.targetFilePath,"");assert.equal(b.arConfig.foregroundPath,"mask");
  assert.equal(b.arConfig.layers?.[0].alphaPacking,"side-by-side");
  assert.equal(b.overlayPath,null);assert.equal(a.targetImagePath,"old");
  b.arConfig.layers!.push({...b.arConfig.layers![0],id:"other",type:"image",assetPath:"other.png"});
  const c=applyMediaRevision(b,{video:{path:"newer.mp4",aspect:1,id:"ignored"}});
  assert.equal(c.arConfig.layers?.[0].id,"v");assert.equal(c.arConfig.layers?.[1].assetPath,"other.png");
  assert.notEqual(artworkMediaVersion(b),artworkMediaVersion(c));
  assert.equal(c.targetImagePath,"new");
});
