export type VideoBackground = "auto" | "black" | "keep";
export function validVideoBackground(value: unknown): value is VideoBackground {
  return value === "auto" || value === "black" || value === "keep";
}
// A conservative matte heuristic, not semantic video segmentation. Require
// dark, nearly neutral pixels in all four corners of every sampled frame.
export function blackMatteFrame(rgb: Uint8Array, side = 32): boolean {
  if (side < 8 || rgb.length !== side * side * 3) return false;
  for (const y0 of [0,side-4]) for (const x0 of [0,side-4]) {
    let dark = 0;
    for (let y=y0;y<y0+4;y++) for(let x=x0;x<x0+4;x++) {
      const i=(y*side+x)*3, r=rgb[i],g=rgb[i+1],b=rgb[i+2];
      if(Math.max(r,g,b)<=24 && Math.max(r,g,b)-Math.min(r,g,b)<=12) dark++;
    }
    if(dark<14)return false;
  }
  return true;
}
export function videoAlphaFilter(hasAlpha: boolean, mode: VideoBackground, detected: boolean): string {
  return !hasAlpha && (mode==="black" || (mode==="auto" && detected)) ? ",colorkey=0x000000:0.09:0.10" : "";
}
export function videoHasAlpha(pixFmt: string | undefined, alphaMode: string | undefined) {
  return alphaMode==="1" || /^(yuva|rgba|bgra|argb|abgr|gbrap|ya[0-9]|ayuv|vuya|pal8)/i.test(pixFmt??"");
}
