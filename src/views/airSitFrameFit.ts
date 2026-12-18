import type L from 'leaflet';
import { referenceFor, referenceZoom, registerImage, type Registration, type XY } from './airSitRegistration';

// Keep the NC-AirSit viewport constant. Only its outside CSS transform changes.
// The source can reflow and reset its camera if resized or moved in the DOM.
export const frameWidth=1100, frameHeight=1088;
export const frameCrop={left:62,top:215,right:1038,bottom:1023};
const prefix='vigie.airsit.frame.v1.';
type Reference = NonNullable<ReturnType<typeof referenceFor>>;

export function framePoint(f:Registration,p:XY) {
  const x=p.x-f.dst.x, y=p.y-f.dst.y, d=f.a**2+f.b**2;
  return {x:f.src.x+(f.a*x+f.b*y)/d,y:f.src.y+(f.a*y-f.b*x)/d};
}

export function insideFrame(p:XY) {
  return Number.isFinite(p?.x) && Number.isFinite(p?.y) && p.x>frameCrop.left && p.x<frameCrop.right &&
    p.y>frameCrop.top && p.y<frameCrop.bottom;
}

export function frameFit(ref:Reference, points:XY[]) {
  if(points.length!==3 || !points.every(insideFrame)) return null;
  const fit=registerImage(ref.marks,points,frameWidth,frameHeight);
  if (!fit || !ref.ends.every(end=>insideFrame(framePoint(fit,end)))) return null;
  return fit;
}

function layout(ref:Reference) {
  return ref.marks.map(p=>p.id+'@'+Math.round(p.x)+','+Math.round(p.y)).join('|');
}
export function forgetFrame(site:string) {
  try { localStorage.removeItem(prefix+site);return true; } catch {return false;}
}

export function saveFrame(site:string, points:XY[]) {
  const ref=referenceFor(site);
  if(!ref || !frameFit(ref,points)) return false;
  try {
    localStorage.setItem(prefix+site, JSON.stringify({site,layout:layout(ref),points:points.map(({x,y})=>({x,y}))}));
    return true;
  } catch {forgetFrame(site);return false;}
}

// Calibrated in the embedded 1100 × 1088 viewport, in 06L / 24L / 24R order.
// Only supersede exact presets. Never replace a user's adjusted points.
const previousCYUL=[
  [{x:255,y:780},{x:932,y:463},{x:655,y:345}],
  [{x:251,y:771},{x:927,y:456},{x:654,y:334}],
];
// Both runway axes were offset equally. Translating all source points by
// (+2,+4) moves the frame up and left at every zoom without changing its scale or angle.
const embeddedCYUL=[{x:253,y:775},{x:929,y:460},{x:656,y:338}];
function previousGuide(site:string, points:XY[]) {
  return site==='CYUL' && previousCYUL.some(guide=>guide.every((p,i)=>p.x===points[i].x && p.y===points[i].y));
}

// A proposal never authorizes application. We cannot read the foreign frame to
// verify the selected airport, clock, movement, or current camera position.
export function frameProposal(site:string):{points:XY[]; kind:'saved'|'guide'|'manual'} {
  const ref=referenceFor(site);
  if (ref) {
    try {
      const raw=localStorage.getItem(prefix+site);
      if(raw && raw.length<1024) {
        const data=JSON.parse(raw);
        if(data?.site===site && data.layout===layout(ref) && Array.isArray(data.points) && frameFit(ref,data.points) &&
            !previousGuide(site,data.points))
          return {points:data.points.map(({x,y}:XY)=>({x,y})),kind:'saved'};
      }
    } catch { /* A browser can disable storage. Manual registration still works. */ }
    if(site==='CYUL' && ref.marks.map(m=>m.id).join()==='06L,24L,24R' && frameFit(ref,embeddedCYUL))
      return {points:embeddedCYUL.map(p=>({...p})),kind:'guide'};
  }
  return {points:[],kind:'manual'};
}

// Project the outside of the unchanged, inert frame into Leaflet container
// coordinates. The map keeps all touch gestures. No frame DOM or pixels are read.
export function placeFrame(map:L.Map,base:L.TileLayer|null,viewport:HTMLElement,plane:HTMLElement,fit:Registration) {
  const container=map.getContainer();
  const prevMax=map.options.maxZoom, baseMax=base?.options.maxZoom, native=base?.options.maxNativeZoom;
  if(base && baseMax!=null && baseMax<16) {
    base.options.maxNativeZoom=native??baseMax; base.options.maxZoom=16;
  }
  if(map.getMaxZoom()<16) map.setMaxZoom(16);
  let zooming=false;
  const locate=()=>{
    const parent=viewport.offsetParent;
    if(!parent || !container.isConnected || !container.clientWidth || zooming) {
      plane.style.visibility='hidden';return;
    }
    const scale=map.getZoomScale(map.getZoom(),referenceZoom);
    const shift=map.layerPointToContainerPoint([0,0]);
    const origin=map.getPixelOrigin(), a=fit.a*scale,b=fit.b*scale;
    const x=fit.dst.x*scale-origin.x+shift.x-a*fit.src.x+b*fit.src.y;
    const y=fit.dst.y*scale-origin.y+shift.y-b*fit.src.x-a*fit.src.y;
    plane.style.transform='matrix('+[a,b,-b,a,x,y].join(',')+')';
    plane.style.visibility='visible';
  };
  const size=()=>{
    const parent=viewport.offsetParent;
    if(!parent) return;
    const box=container.getBoundingClientRect(), outer=parent.getBoundingClientRect();
    viewport.style.left=box.left-outer.left+parent.scrollLeft-parent.clientLeft+'px';
    viewport.style.top=box.top-outer.top+parent.scrollTop-parent.clientTop+'px';
    viewport.style.width=box.width+'px'; viewport.style.height=box.height+'px';
    locate();
  };
  const hide=()=>{zooming=true;plane.style.visibility='hidden';};
  const show=()=>{zooming=false;size();};
  const observer=new ResizeObserver(size);
  observer.observe(container);
  if(viewport.offsetParent) observer.observe(viewport.offsetParent);
  map.on('zoomstart',hide).on('zoomend',show).on('viewreset resize',size).on('move moveend',locate);
  size();
  return ()=>{
    observer.disconnect();
    map.off('zoomstart',hide).off('zoomend',show).off('viewreset resize',size).off('move moveend',locate);
    for(const key of ['left','top','width','height']) viewport.style.removeProperty(key);
    plane.style.removeProperty('visibility'); plane.style.removeProperty('transform');
    if(base){base.options.maxZoom=baseMax; base.options.maxNativeZoom=native;}
    if(container.isConnected){
      if(map.options.maxZoom!==prevMax) map.setMaxZoom(prevMax!);
      if(map.getZoom()>map.getMaxZoom()) map.setZoom(map.getMaxZoom(),{animate:false});
    }
  };
}
