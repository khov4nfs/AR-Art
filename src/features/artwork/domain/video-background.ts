export type VideoBackground = "auto" | "black" | "keep";
export function validVideoBackground(value: unknown): value is VideoBackground {
  return value === "auto" || value === "black" || value === "keep";
}
// Black matte is not semantic segmentation. Animated foreground can cross
// corners, so measure neutral dark background connected to the outer border.
// Ignore nearly blank black transitions when making a sequence decision.
export type MatteFrame = "matte" | "blank" | "other";
export const MATTE_SAMPLE_FRACTIONS = [.10,.25,.40,.55,.70,.85] as const;
export function classifyBlackMatteFrame(rgb: Uint8Array, side = 32): MatteFrame {
  if (!Number.isInteger(side) || side < 8 || side > 128 || rgb.length !== side*side*3) return "other";
  const n=side*side, dark=new Uint8Array(n);
  let total=0;
  for(let i=0;i<n;i++){
    const r=rgb[i*3],g=rgb[i*3+1],b=rgb[i*3+2];
    if(Math.max(r,g,b)<=24 && Math.max(r,g,b)-Math.min(r,g,b)<=12){dark[i]=1;total++;}
  }
  if(total/n>=.97)return "blank";
  if(total/n<.30)return "other";
  const sides=[0,0,0,0];
  const seen=new Uint8Array(n), queue:number[]=[];
  const visit=(i:number)=>{if(dark[i]&&!seen[i]){seen[i]=1;queue.push(i);}};
  for(let k=0;k<side;k++){
    const edges=[k,(side-1)*side+k,k*side,k*side+side-1];
    edges.forEach((i,j)=>{sides[j]+=dark[i];visit(i);});
  }
  // Letterboxing or a single dark edge is insufficient.
  if(sides.filter(v=>v/side>=.25).length<3 || sides.reduce((a,b)=>a+b,0)/(4*side)<.50)return "other";
  for(let q=0;q<queue.length;q++){
    const i=queue[q],x=i%side,y=Math.floor(i/side);
    if(x>0)visit(i-1);if(x<side-1)visit(i+1);
    if(y>0)visit(i-side);if(y<side-1)visit(i+side);
  }
  // Bars may connect to three or four edges, but a true matte should
  // also surround the subject inside the image, not only at the edges.
  const lo=Math.floor(side/4), hi=side-lo;
  let interior=0;
  for(let y=lo;y<hi;y++)for(let x=lo;x<hi;x++)interior+=seen[y*side+x];
  if(interior/((hi-lo)**2)<.15)return "other";
  return queue.length/n>=.30 && queue.length/total>=.80 ? "matte" : "other";
}
export function blackMatteFrame(rgb: Uint8Array, side = 32): boolean {
  return classifyBlackMatteFrame(rgb,side)==="matte";
}
export function blackMatteSequence(frames: readonly MatteFrame[]): boolean {
  return frames.filter(f=>f==="matte").length>=2 && frames.every(f=>f==="blank"||f==="matte");
}
export function videoAlphaFilter(hasAlpha: boolean, mode: VideoBackground, detected: boolean): string {
  return !hasAlpha && (mode==="black" || (mode==="auto" && detected)) ? ",colorkey=0x000000:0.09:0.10" : "";
}
export function videoHasAlpha(pixFmt: string | undefined, alphaMode: string | undefined) {
  return alphaMode==="1" || /^(yuva|rgba|bgra|argb|abgr|gbrap|ya[0-9]|ayuv|vuya|pal8)/i.test(pixFmt??"");
}


export function packedAlphaFilter(matte: string): string {
  return "[0:v]scale=w='min(iw,960)':h='min(ih,1920)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba" + matte + ",split=2[clr][trans];[clr]format=yuv420p[c];[trans]alphaextract,format=yuv420p[a];[c][a]hstack=inputs=2,format=yuv420p[v]";
}
