import { referenceFor, registerImage, type XY } from './airSitRegistration';

type Strip = { start:XY; end:XY; length:number };
const distance=(p:XY,q:XY)=>Math.hypot(p.x-q.x,p.y-q.y);
const between=(start:XY,end:XY):Strip=>({start,end,length:distance(start,end)});
const ends=(s:Strip)=>[s.start,s.end];

// One directional projection for each known runway heading. A candidate needs two
// long, opposite edges at a plausible separation. This is only a proposal for review.
function strips(grey:Uint8Array,w:number,h:number,angle:number):Strip[] {
  const c=Math.cos(angle),s=Math.sin(angle), radius=Math.ceil(Math.hypot(w,h))+3;
  const pos=new Float32Array(2*radius), neg=new Float32Array(2*radius);
  const left=Math.ceil(.02*w)+2,right=Math.floor(.98*w)-2;
  const top=Math.ceil(.2*h)+2,bottom=Math.floor(.98*h)-2;
  for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
    const i=y*w+x;
    const dx=grey[i+1]-grey[i-1], dy=grey[i+w]-grey[i-w];
    const v=c*dy-s*dx;
    if (Math.abs(v)<12 || Math.abs(c*dx+s*dy)>Math.abs(v)*.65) continue;
    const votes=v>0?pos:neg;
    votes[radius+Math.round(c*y-s*x)] += Math.min(Math.abs(v),55);
  }
  function peaks(arr:Float32Array) {
    const out:number[]=[];
    for(let i=1;i<arr.length-1;i++) if (arr[i]>520 && arr[i]>=arr[i-1] && arr[i]>arr[i+1]) out.push(i);
    return out.sort((a,b)=>arr[b]-arr[a]).slice(0,22).map(i=>i-radius);
  }
  const rises=peaks(pos),falls=peaks(neg);
  const result:Strip[]=[];
  for(const rise of rises) for(const fall of falls) {
    const width=Math.abs(fall-rise);
    if (width<2 || width>24) continue;
    const mid=(rise+fall)/2, sign=Math.sign(fall-rise);
    const loc=(t:number)=>({x:c*t-s*mid,y:s*t+c*mid});
    const delta=Math.min(1.45,width*.39);
    const pixel=(t:number,q:number)=>grey[Math.round(c*t-s*q)+Math.round(s*t+c*q)*w];
    const hits:number[]=[];
    const finish=()=>{
      // Digits next to a runway end can extend a few intermittent edge pixels.
      // Trim those tails without splitting a strip at a taxiway intersection.
      if(hits.length<22){ hits.length=0; return; }
      const tones=hits.map(t=>pixel(t,mid+.21*width)).sort((a,b)=>a-b);
      const tone=tones[Math.floor(tones.length/2)];
      const pavement=(t:number)=>{
        let near=0;
        for(let i=-2;i<=2;i++) if(Math.abs(pixel(t,mid+i*.14*width)-tone)<25) near++;
        return near>=3;
      };
      let lo=0,hi=hits.length-1;
      while(lo+3<hi && (hits[lo+3]-hits[lo]>5 || !pavement(hits[lo]) || !pavement(hits[lo]+1))) lo++;
      while(hi-3>lo && (hits[hi]-hits[hi-3]>5 || !pavement(hits[hi]) || !pavement(hits[hi]-1))) hi--;
      const start=hits[lo],last=hits[hi];
      if (last-start>=38 && hi-lo+1>(last-start)*.57 && width<(last-start)*.067+2)
        result.push(between(loc(start),loc(last)));
      hits.length=0;
    };
    for(let t=-radius;t<=radius;t++) {
      const x=c*t-s*mid, y=s*t+c*mid;
      const pad=width/2+2;
      if(x<left+pad || x>right-pad || y<top+pad || y>bottom-pad) continue;
      if ((pixel(t,rise+sign*delta)-pixel(t,rise-sign*delta))*sign<10 ||
          (pixel(t,fall-sign*delta)-pixel(t,fall+sign*delta))*sign<10) continue;
      if (hits.length && t-hits[hits.length-1]>Math.min(46,6+width*3)) finish();
      hits.push(t);
    }
    if (hits.length) finish();
  }
  return result.sort((a,b)=>b.length-a.length).slice(0,24);
}

// Fit the whole north-up airport at a common scale and translation, not just one
// runway. Unknown, incomplete and ambiguous layouts stay in the manual viewer.
export function detectRunways(site:string,grey:Uint8Array,w:number,h:number):XY[]|null {
  const ref=referenceFor(site);
  if(!ref || !Number.isInteger(w) || !Number.isInteger(h) || w<160 || h<120 ||
    w>1024 || h>1024 || grey.length!==w*h) return null;
  const groups=new Map<number,Strip[]>();
  const lines=ref.lines.map(([p,q])=>between(p,q));
  const options=lines.map(({start:p,end:q})=>{
    const angle=Math.atan2(q.y-p.y,q.x-p.x);
    const key=Math.round(angle*500);
    if(!groups.has(key)) groups.set(key,strips(grey,w,h,angle));
    return groups.get(key)!;
  });
  if(options.some(rows=>!rows.length)) return null;
  const span=distance(ref.marks[0],ref.marks[1]);
  const proposals:{marks:XY[];error:number}[]=[];
  const fit=(world:XY[],pixels:XY[])=>{
    const mean=(pts:XY[])=>({x:pts.reduce((s,p)=>s+p.x,0)/pts.length,y:pts.reduce((s,p)=>s+p.y,0)/pts.length});
    const a=mean(world), b=mean(pixels);
    let dot=0,norm=0;
    for(const [i,p] of world.entries()) {
      const u=p.x-a.x, v=p.y-a.y;
      dot+=u*(pixels[i].x-b.x)+v*(pixels[i].y-b.y); norm+=u*u+v*v;
    }
    const scale=dot/norm;
    return {scale,project:(p:XY)=>({x:b.x+scale*(p.x-a.x),y:b.y+scale*(p.y-a.y)})};
  };
  for(const [i,axis] of lines.entries()) for(const seed of options[i]) {
    const start=fit(ends(axis),ends(seed));
    if(start.scale<=0) continue;
    const observed:XY[]=[],used=new Set<Strip>();
    for(const [j,line] of lines.entries()) {
      const p=start.project(line.start), q=start.project(line.end);
      const error=(r:Strip)=>Math.max(distance(r.start,p),distance(r.end,q));
      const best=options[j].reduce((a,b)=>error(a)<error(b)?a:b);
      if(error(best)>Math.max(9,.05*start.scale*span) || used.has(best)) break;
      used.add(best); observed.push(...ends(best));
    }
    if(observed.length!==ref.ends.length) continue;
    const {scale,project}=fit(ref.ends,observed);
    const error=Math.max(...ref.ends.map((p,j)=>distance(project(p),observed[j])));
    if(error>Math.max(3.5,.015*scale*span)) continue;
    const marks=ref.marks.map(project);
    if(registerImage(ref.marks,marks,w,h)) proposals.push({marks,error});
  }
  if (!proposals.length) return null;
  const best=proposals.sort((a,b)=>a.error-b.error)[0].marks;
  return proposals.some(p=>p.marks.some((pt,i)=>distance(pt,best[i])>5))?null:best;
}
