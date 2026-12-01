import type { Artwork, ArtworkSpatialLayerConfig } from "./artwork";
export function artworkMediaVersion(artwork: Artwork) {
  return JSON.stringify([artwork.targetImagePath,artwork.targetFilePath,artwork.overlayPath,
    artwork.arConfig,artwork.title,artwork.artistName,artwork.description,artwork.status]);
}
export function applyMediaRevision<T extends Artwork>(artwork:T, input:{ target?: {path:string;foreground:string;hash:string;aspect:number}; video?: {path:string;aspect:number;id:string} }):T {
  const result=structuredClone(artwork);
  if(input.target){
    result.targetImagePath=input.target.path;
    result.targetFilePath="";
    result.targetImageHash=input.target.hash;
    result.arConfig.foregroundPath=input.target.foreground;
    result.arConfig.targetAspectRatio=input.target.aspect;
  }
  if(input.video){
    const v=input.video;
    const layers=result.arMode==="spatial_layers" ? [...(result.arConfig.layers??[])] : [];
    const index=layers.findIndex(l=>l.type==="video");
    const replacement:ArtworkSpatialLayerConfig={
      ...(index>=0 ? layers[index] : {
        id:v.id,type:"video",fitToTarget:true,
        transform:{position:{x:0,y:0,z:.003},rotation:{x:0,y:0,z:0},scale:{x:1,y:1,z:1}},
        animation:{type:"none"},blendMode:"normal"
      }),
      assetPath:v.path,mimeType:"video/mp4",aspectRatio:v.aspect,alphaPacking:"side-by-side",
    };
    if(index>=0)layers[index]=replacement;else layers.push(replacement);
    result.arMode="spatial_layers";
    result.arConfig.layers=layers;
    result.overlayPath=null;result.overlayType=null;result.overlayAspectRatio=null;
  }
  return result;
}
