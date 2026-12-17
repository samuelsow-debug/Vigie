import { referenceFor, registerImage, type XY } from './airSitRegistration';

const prefix='vigie.airsit.align.v1.';
type Profile={site:string; layout:string; w:number; h:number; points:XY[]; keys:string[]};
function layout(site:string) {
  return referenceFor(site)?.marks.map(p=>p.id+'@'+Math.round(p.x)+','+Math.round(p.y)).join('|');
}

// Compact local comparisons, not a saved screenshot. No raw colour, time, aircraft
// labels or credentials. Weak contrasts are left out of the comparison.
export function signature(sample:Uint8Array) {
  if(sample.length!==1600) return '';
  let key='', n=0;
  for(let i=0;i<256;i++){
    const delta=sample[(i*683+67)%1600]-sample[(i*239+374)%1600];
    if(Math.abs(delta)<12) key+='0';
    else { n++;key+=delta>0?'1':'2'; }
  }
  return n>=14?key:'';
}
function agrees(saved:string, now:string) {
  let valid=0, match=0;
  if (!now) return false;
  for(let i=0;i<256;i++) {
    if (saved[i]==='0' && now[i]==='0') continue;
    valid++;
    if(saved[i]===now[i]) match++;
  }
  return valid>=14 && match>=valid*.84;
}

export function getProfile(site:string):Profile|null {
  try {
    const ref=referenceFor(site);
    if(!ref) return null;
    const raw=localStorage.getItem(prefix+site);
    if(!raw || raw.length>2500) return null;
    const p=JSON.parse(raw);
    if(!p || p.site!==site || p.layout!==layout(site) ||
       ![p.w,p.h].every(n=>Number.isInteger(n) && n>0 && n<=16384) ||
       !Array.isArray(p.points) || !p.points.every((pt:XY)=>Number.isFinite(pt?.x) && Number.isFinite(pt?.y)) ||
       !registerImage(ref.marks,p.points,p.w,p.h) ||
       !Array.isArray(p.keys) || p.keys.length!==3 ||
       !p.keys.every((k:unknown)=>typeof k==='string' && /^[012]{256}$/.test(k))) return null;
    return p;
  } catch { return null; }
}

export function forgetProfile(site:string) {
  try { localStorage.removeItem(prefix+site); return true; } catch { return false; }
}

// Profiles are written only after an explicit review. An unsuccessful write must
// not silently reinstate an older calibration on the next visit.
export function saveProfile(site:string,w:number,h:number,points:XY[],samples:Uint8Array[]) {
  const ref=referenceFor(site);
  if(!ref || !registerImage(ref.marks,points,w,h)) return false;
  const keys=samples.map(signature);
  try {
    if (keys.length!==3 || !keys.every(Boolean)) throw Error();
    const profile:Profile={site,layout:layout(site)!,w,h,points:points.map(({x,y})=>({x,y})),keys};
    localStorage.setItem(prefix+site,JSON.stringify(profile));
    return true;
  } catch { forgetProfile(site);return false; }
}

export function restoredPoints(profile:Profile,w:number,h:number,read:(pts:XY[])=>Uint8Array[]) {
  const ref=referenceFor(profile.site);
  if (!ref) return null;
  // Same scale with a recentered viewport, or uniform resizing of the captured tab.
  const scales=new Set([1,w/profile.w,h/profile.h]);
  for (const scale of scales) {
    const points=profile.points.map(p=>({x:w/2+(p.x-profile.w/2)*scale,y:h/2+(p.y-profile.h/2)*scale}));
    if(!registerImage(ref.marks,points,w,h)) continue;
    const samples=read(points);
    if(samples.length===3 && samples.every((s,i)=>agrees(profile.keys[i],signature(s)))) return points;
  }
  return null;
}
