/** Same-view reference pose. Coordinates are camera rays (x right, y down,
 * z forward), with the reference width normalized to one. Depth is relative,
 * not meters. No assumptions about the unseen back of a ceramic artwork. */
export type Point2 = { x: number; y: number };
export type RayPair = { from: Point2; to: Point2 };
type Vec = [number, number, number];
export type RelativePose = { translation: Vec; right: Vec; down: Vec; normal: Vec; kind: "frontal" | "perspective" };

const dot = (a: Vec, b: Vec) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const mul = (v: Vec, k: number): Vec => [v[0]*k,v[1]*k,v[2]*k];
const sub = (a: Vec,b: Vec): Vec => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const cross = (a: Vec,b: Vec): Vec => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const norm = (v: Vec) => Math.hypot(...v);
const unit = (v: Vec): Vec => mul(v,1/norm(v));

/** Least-squares in-plane motion; useful for patch flow and as a stable
 * front-facing prior when a tiny tilt cannot be distinguished from noise. */
export function fitSimilarity(pairs: readonly RayPair[]) {
  if (pairs.length < 3) return null;
  const mean = (key: "from" | "to") => ({
    x:pairs.reduce((s,p)=>s+p[key].x,0)/pairs.length,
    y:pairs.reduce((s,p)=>s+p[key].y,0)/pairs.length,
  });
  const f=mean("from"), t=mean("to");
  let d=0, aa=0, bb=0;
  for(const p of pairs) {
    const x=p.from.x-f.x,y=p.from.y-f.y,u=p.to.x-t.x,v=p.to.y-t.y;
    d+=x*x+y*y; aa+=x*u+y*v; bb+=x*v-y*u;
  }
  if(d<1e-8) return null;
  const a=aa/d,b=bb/d;
  if(!Number.isFinite(a+b)||Math.hypot(a,b)<1e-8)return null;
  return {a,b,tx:t.x-a*f.x+b*f.y,ty:t.y-b*f.x-a*f.y};
}

export function applySimilarity(p:Point2,m:{a:number;b:number;tx:number;ty:number}):Point2{
  return {x:m.a*p.x-m.b*p.y+m.tx,y:m.b*p.x+m.a*p.y+m.ty};
}

function linearSolve(rows:number[][], rhs:number[]) {
  const n=8;
  const a=Array.from({length:n},()=>Array<number>(n+1).fill(0));
  for(let k=0;k<rows.length;k++) for(let i=0;i<n;i++){
    a[i][n]+=rows[k][i]*rhs[k];
    for(let j=0;j<n;j++)a[i][j]+=rows[k][i]*rows[k][j];
  }
  for(let i=0;i<n;i++){
    let pivot=i;
    for(let j=i+1;j<n;j++)if(Math.abs(a[j][i])>Math.abs(a[pivot][i]))pivot=j;
    if(Math.abs(a[pivot][i])<1e-10)return null;
    [a[i],a[pivot]]=[a[pivot],a[i]];
    const scale=a[i][i];
    for(let j=i;j<=n;j++)a[i][j]/=scale;
    for(let k=0;k<n;k++)if(k!==i){
      const factor=a[k][i];
      for(let j=i;j<=n;j++)a[k][j]-=factor*a[i][j];
    }
  }
  const result=a.map(row=>row[n]);
  return result.every(Number.isFinite)?result:null;
}

function perspective(pairs:readonly RayPair[]):RelativePose|null{
  const rows:number[][]=[],rhs:number[]=[];
  for(const p of pairs){
    const {x,y}=p.from,{x:u,y:v}=p.to;
    rows.push([x,y,1,0,0,0,-u*x,-u*y],[0,0,0,x,y,1,-v*x,-v*y]);
    rhs.push(u,v);
  }
  const h=linearSolve(rows,rhs);
  if(!h)return null;
  const x:Vec=[h[0],h[3],h[6]],y:Vec=[h[1],h[4],h[7]];
  const nx=norm(x),ny=norm(y);
  if(Math.min(nx,ny)<1e-6||Math.max(nx,ny)/Math.min(nx,ny)>1.25||Math.abs(dot(x,y)/(nx*ny))>0.20)return null;
  const right=unit(x),down=unit(sub(y,mul(right,dot(y,right)))),normal=cross(right,down);
  // This product is registered from only one view. Reject large inferred tilt
  // instead of presenting speculative unseen geometry as reliable tracking.
  if(normal[2]<Math.cos(Math.PI/6))return null;
  const translation=mul([h[2],h[5],1],2/(nx+ny));
  return {translation,right,down,normal,kind:"perspective"};
}

export function projectRelativePose(p:Point2,pose:RelativePose):Point2|null{
  const t=pose.translation,r=pose.right,d=pose.down;
  const z=t[2]+p.x*r[2]+p.y*d[2];
  if(z<=0.05)return null;
  return {x:(t[0]+p.x*r[0]+p.y*d[0])/z,y:(t[1]+p.x*r[1]+p.y*d[1])/z};
}

function error(pairs:readonly RayPair[],pose:RelativePose){
  const residuals=pairs.map(p=>{
    const v=projectRelativePose(p.from,pose);
    return v?Math.hypot(v.x-p.to.x,v.y-p.to.y):Infinity;
  });
  return Math.sqrt(residuals.reduce((s,e)=>s+e*e,0)/pairs.length);
}

/** Conservative same-view 6-axis plane pose. Use perspective only when the
 * correspondences support it materially better than the frontal solution.
 * This does not reconstruct the artwork or infer metric camera calibration. */
export function solveRelativePose(pairs:readonly RayPair[]):RelativePose|null{
  if(pairs.length<4||pairs.some(p=>![p.from.x,p.from.y,p.to.x,p.to.y].every(Number.isFinite)))return null;
  const xs=pairs.map(p=>p.from.x),ys=pairs.map(p=>p.from.y);
  if(Math.max(...xs)-Math.min(...xs)<0.15||Math.max(...ys)-Math.min(...ys)<0.15)return null;
  const m=fitSimilarity(pairs);
  if(!m)return null;
  const scale=Math.hypot(m.a,m.b),depth=1/scale;
  if(depth<0.15||depth>30)return null;
  const frontal:RelativePose={translation:[m.tx*depth,m.ty*depth,depth],
    right:[m.a/scale,m.b/scale,0],down:[-m.b/scale,m.a/scale,0],normal:[0,0,1],kind:"frontal"};
  const baseline=error(pairs,frontal);
  const p=pairs.length>=8?perspective(pairs):null;
  if(p){
    const e=error(pairs,p);
    if(p.translation[2]>=0.15&&p.translation[2]<=30&&e<0.035&&e<baseline*0.75&&baseline-e>0.003)return p;
  }
  return baseline<0.055?frontal:null;
}


/** Map a previously verified point through the last observed similarity pose.
 * This predicts only a search center, never a new observation. */
export function predictAnchorPoint(point: Point2, anchor: Point2 & {width:number;angle:number},
  hint: Point2 & {width:number;angle:number}): Point2 {
  const scale = hint.width / anchor.width;
  const roll = hint.angle - anchor.angle;
  const a = Math.cos(roll)*scale, b = Math.sin(roll)*scale;
  const x = point.x-anchor.x, y = point.y-anchor.y;
  return {x:hint.x+a*x-b*y,y:hint.y+b*x+a*y};
}

/** The independently verified 2D pose provides a frontal prior when sparse
 * local-flow points cannot support a new homography. Validate it against
 * measured ray correspondences; never manufacture additional inliers. */
export function solveTrackedFrontal(center: Point2, rightPoint: Point2, pairs: readonly RayPair[]): RelativePose | null {
  if (pairs.length < 4 || ![center.x,center.y,rightPoint.x,rightPoint.y].every(Number.isFinite) ||
      pairs.some(p=>![p.from.x,p.from.y,p.to.x,p.to.y].every(Number.isFinite))) return null;
  const xs=pairs.map(p=>p.from.x),ys=pairs.map(p=>p.from.y);
  const w=Math.max(...xs)-Math.min(...xs), h=Math.max(...ys)-Math.min(...ys);
  if(w<.10 || h<.10)return null;
  const mx=xs.reduce((s,x)=>s+x,0)/xs.length, my=ys.reduce((s,y)=>s+y,0)/ys.length;
  let xx=0,yy=0,xy=0;
  for(const p of pairs){const x=(p.from.x-mx)/w,y=(p.from.y-my)/h;xx+=x*x;yy+=y*y;xy+=x*y;}
  if(xx*yy-xy*xy<.05*xx*yy)return null;
  const a=rightPoint.x-center.x,b=rightPoint.y-center.y;
  const scale=Math.hypot(a,b),depth=1/scale;
  if(!Number.isFinite(depth)||depth<.15||depth>30)return null;
  const pose:RelativePose={translation:[center.x*depth,center.y*depth,depth],
    right:[a/scale,b/scale,0],down:[-b/scale,a/scale,0],normal:[0,0,1],kind:"frontal"};
  if(error(pairs,pose)>=.055)return null;
  if(pairs.some(p=>{const q=projectRelativePose(p.from,pose);return !q||Math.hypot(q.x-p.to.x,q.y-p.to.y)>.075;}))return null;
  return pose;
}
