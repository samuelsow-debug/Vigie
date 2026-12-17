import { getAirport } from '../airports';

// Only sites present in the NC-AirSit selector. There are no inferred aircraft positions.
export const airSitSites = ['CYYT','CYHZ','CYQB','CYUL','CYOW','CYYZ','CYWG','CYYC','CYVR'];
export type XY = { x:number; y:number };
export type Landmark = XY & { id:string; lat:number; lon:number };
export const referenceZoom = 18;
const world = 256 * 2 ** referenceZoom;
const rad = Math.PI / 180;
const subtract = (p:XY,q:XY) => ({ x:p.x-q.x, y:p.y-q.y });
const length = (p:XY) => Math.hypot(p.x,p.y);
const cross = (p:XY,q:XY) => p.x*q.y-p.y*q.x;
const average = (pts:XY[]) => ({
  x:pts.reduce((s,p)=>s+p.x,0)/pts.length, y:pts.reduce((s,p)=>s+p.y,0)/pts.length,
});

// Leaflet's EPSG:3857 world pixels. Use runway pavement ends, including displaced thresholds.
export function referenceFor(site:string) {
  const ends:Landmark[] = [];
  const lines:Landmark[][] = [];
  if (airSitSites.includes(site)) for (const runway of getAirport(site)?.runways ?? []) {
    const line:Landmark[] = [];
    for (const {id,lat,lon} of runway.ends) {
      if (lat == null || lon == null) continue;
      const x = world * (0.5 + lon/360);
      const y = world * (0.5 - Math.asinh(Math.tan(rad*lat))/(2*Math.PI));
      line.push({id,lat,lon,x,y});
    }
    if (line.length===2) { lines.push(line); ends.push(...line); }
  }
  // Long baseline, then the end farthest from that line for an independent check.
  let baseline=0, a=ends[0], b=ends[1];
  for (const p of ends) for (const q of ends) {
    const d=length(subtract(p,q));
    if (d>baseline) {baseline=d; a=p; b=q;}
  }
  if (!baseline) return null;
  const axis=subtract(b,a);
  const area=(p:XY)=>Math.abs(cross(axis,subtract(p,a)));
  const c=ends.reduce((best,p)=>area(p)>area(best)?p:best);
  if (area(c)<0.1*baseline**2) return null;
  return {lines, marks:[a,b,c], ends};
}

export function transform(scaleX:number, scaleY:number, p:XY):XY {
  return {x:scaleX*p.x-scaleY*p.y, y:scaleY*p.x+scaleX*p.y};
}

// A similarity transform preserves shape. An unconstrained affine warp would fit three
// arbitrary clicks perfectly, even when the third landmark belongs to another runway.
export function registerImage(marks:Landmark[], points:XY[], width:number, height:number) {
  if (points.length!==3 || marks.length!==3 || !(width>0 && height>0) ||
      !points.every(p=>p.x>=width*.02 && p.x<=width*.98 && p.y>=height*.2 && p.y<=height*.98)) return null;
  const v=subtract(points[1],points[0]), g=subtract(marks[1],marks[0]);
  const span=length(v);
  if (span<Math.max(125,Math.min(width,height)*.19)) return null;
  const x=(g.x*v.x+g.y*v.y)/(span*span), y=cross(v,g)/(span*span);
  if (Math.abs(Math.atan2(y,x))>3*rad) return null;
  const check=transform(x,y,subtract(points[2],points[0]));
  const residual=length(subtract(check,subtract(marks[2],marks[0])));
  const metresPerUnit=40075016.686*Math.cos(marks[0].lat*rad)/world;
  if (!(residual<length(g)*.024 && residual*metresPerUnit<75)) return null;
  const src=average(points), dst=average(marks);
  let dot=0,det=0,norm=0;
  marks.forEach((mark,i)=>{
    const a=subtract(points[i],src), b=subtract(mark,dst);
    dot+=a.x*b.x+a.y*b.y; det+=cross(a,b); norm+=a.x*a.x+a.y*a.y;
  });
  return {src,dst,a:dot/norm,b:det/norm,width,height,span};
}
export type Registration = NonNullable<ReturnType<typeof registerImage>>;

// Compare local luminance around selected runway ends, keeping no frame history.
// Ignore modest compression noise and tolerate a tag briefly crossing one landmark.
export function matchingPatches(original:Uint8Array[], next:Uint8Array[], required:2|3=2) {
  if (original.length!==3 || next.length!==3) return false;
  let matches=0;
  for (let i=0;i<3;i++) {
    const a=original[i], b=next[i];
    if (!a.length || a.length!==b.length) return false;
    const avg=a.reduce((s,n)=>s+n,0)/a.length;
    const avgB=b.reduce((s,n)=>s+n,0)/b.length;
    let detail=0, changes=0, energyA=0, energyB=0, correlation=0;
    for (let j=0;j<a.length;j++) {
      const u=a[j]-avg, v=b[j]-avgB;
      energyA+=u*u; energyB+=v*v; correlation+=u*v;
      if (Math.abs(u)>9) detail++;
      if (Math.abs(a[j]-b[j])>12) changes++;
    }
    if (detail<a.length*.025) return false;
    // A blank frame in the background colour can match most pixels even after
    // the runway disappears. Require the actual contrast pattern to remain.
    if (changes<=Math.max(detail*.38,a.length*.024) && energyB>0 &&
        correlation>.78*Math.sqrt(energyA*energyB)) matches++;
  }
  return matches>=required;
}
