import type L from 'leaflet';
import { matchingPatches, referenceZoom, type Registration, type XY } from './airSitRegistration';

function buffer(w:number,h:number,read=false) {
  const c=document.createElement('canvas');
  c.width=w; c.height=h;
  const ctx=c.getContext('2d',{willReadFrequently:read});
  if (!ctx) throw Error('canvas');
  return ctx;
}

export function patches(video:HTMLVideoElement|HTMLCanvasElement,points:XY[]) {
  const ctx=buffer(40,40,true);
  const shorter='videoWidth' in video?Math.min(video.videoWidth,video.videoHeight):Math.min(video.width,video.height);
  const side=Math.max(48,shorter*.078);
  return points.map(({x,y})=>{
    ctx.drawImage(video,x-side/2,y-side/2,side,side,0,0,40,40);
    const data=ctx.getImageData(0,0,40,40).data;
    const result=new Uint8Array(1600);
    for (let i=0;i<result.length;i++) result[i]=(data[4*i]+2*data[4*i+1]+data[4*i+2])/4;
    return result;
  });
}

export type AlignedImage = { fit:Registration; marks:XY[]; samples:Uint8Array[]; site:string };
export type Failure = 'moved'|'stalled'|'unreadable';

// Keep one small sample across retries, in memory only. A new decoder frame or
// a fresh registration alone cannot bring a frozen image back onto the map.
type Crop = [number,number,number,number];
export type MapWatch = {
  last?:{pixels:Uint8ClampedArray; crop:Crop; at:number; width:number; height:number};
  stalled?:boolean;
};
function cropFor(f:Registration):Crop {
  const x=Math.max(.02*f.width,f.src.x-1.5*f.span), y=Math.max(.2*f.height,f.src.y-1.5*f.span);
  return [x,y,Math.min(.98*f.width,f.src.x+1.5*f.span)-x,Math.min(.98*f.height,f.src.y+1.5*f.span)-y];
}
function monitor(watch:MapWatch, video:HTMLVideoElement, crop:Crop, check:CanvasRenderingContext2D) {
  const now=performance.now();
  const last=watch.last;
  check.drawImage(video,...crop,0,0,240,135);
  const pixels=check.getImageData(0,0,240,135).data;
  let changed=0;
  if (last) for(let i=0;i<pixels.length && changed<4;i+=4) {
    if (Math.abs(last.pixels[i]-pixels[i])+Math.abs(last.pixels[i+1]-pixels[i+1])+Math.abs(last.pixels[i+2]-pixels[i+2])>46) changed++;
  }
  if (!last || changed>=4) {
    watch.last={pixels,crop,at:now,width:video.videoWidth,height:video.videoHeight};
    if(last) watch.stalled=false;
  } else if(now-last.at>=30000) watch.stalled=true;
  return !watch.stalled;
}
export function canResume(watch:MapWatch,video:HTMLVideoElement,fit:Registration) {
  if(!watch.stalled && (!watch.last || performance.now()-watch.last.at<30000)) return true;
  // A resized frame can shift the toolbar into the old sample. In that case
  // establish a new baseline and require motion inside the new map crop.
  watch.stalled=true;
  if(watch.last && (watch.last.width!==fit.width || watch.last.height!==fit.height)) watch.last=undefined;
  // Compare the same portion of the map, even if new marks differ by a pixel.
  const crop=watch.last?.crop??cropFor(fit);
  return monitor(watch,video,crop,buffer(240,135,true));
}

// Only the map image is drawn, below Vigie's vector layers. Never parse or publish video
// labels as aircraft. Hide while zooming and whenever a source check fails.
export function placeImage(m:L.Map, video:HTMLVideoElement, image:AlignedImage,
    base:L.TileLayer|null, fail:(reason:Failure)=>void, watch:MapWatch) {
  const {fit:f,marks,samples}=image;
  const {width:w,height:h}=f;
  const factor=Math.min(1,2048/w,1440/h);
  const out=buffer(Math.round(w*factor),Math.round(h*factor));
  const node=out.canvas;
  node.className='as-raster';
  node.setAttribute('aria-hidden','true');
  node.style.width=w+'px'; node.style.height=h+'px';
  const check=buffer(240,135,true);
  const crop=cropFor(f), [x,y,cw,ch]=crop;
  let zooming=false, closed=false, frame=0, lastDraw=-Infinity, lastFrame=performance.now();
  const prevMax=m.options.maxZoom;
  const baseMax=base?.options.maxZoom;
  const baseNative=base?.options.maxNativeZoom;
  // Magnify existing base tiles during calibration without fetching more detailed tiles.
  if (base && baseMax!=null && baseMax<16) {
    base.options.maxNativeZoom=baseNative??baseMax; base.options.maxZoom=16;
  }
  if (m.getMaxZoom()<16) m.setMaxZoom(16);
  const locate=()=>{
    const k=m.getZoomScale(m.getZoom(),referenceZoom);
    const origin=m.getPixelOrigin();
    const a=f.a*k,b=f.b*k;
    const left=f.dst.x*k-origin.x-a*f.src.x+b*f.src.y;
    const top=f.dst.y*k-origin.y-b*f.src.x-a*f.src.y;
    node.style.transform='matrix('+[a,b,-b,a,left,top].join(',')+')';
  };
  const hide=()=>{zooming=true;node.hidden=true;};
  const show=()=>{zooming=false;locate();};
  const halt=(reason:Failure)=>{
    if (closed) return;
    if(reason==='stalled') watch.stalled=true;
    closed=true; node.remove(); fail(reason);
  };
  const onHide=()=>{ if(document.hidden) halt('stalled'); };
  const moved=()=>halt('moved');
  const draw=(now:number)=>{
    if (closed) return;
    lastFrame=now;
    if (video.videoWidth!==w || video.videoHeight!==h) return halt('moved');
    if (now-lastDraw>180) {
      const first=lastDraw===-Infinity;
      lastDraw=now;
      try {
        if (!matchingPatches(samples,patches(video,marks),first?3:2)) return halt('moved');
        // A new video frame does not imply new traffic. Test for frozen map content
        // separately, excluding the NC-SPACES toolbar and its clock.
        if (!monitor(watch,video,crop,check)) return halt('stalled');
        if (!zooming) {
          out.drawImage(video,x,y,cw,ch,x*factor,y*factor,cw*factor,ch*factor);
          node.hidden=false;
        }
      } catch { return halt('unreadable'); }
    }
    frame=video.requestVideoFrameCallback(draw);
  };
  node.hidden=true;
  m.getPanes().mapPane.appendChild(node);
  m.on('zoomstart',hide).on('zoomend',show).on('viewreset resize moveend',locate);
  document.addEventListener('visibilitychange',onHide);
  video.addEventListener('resize',moved);
  locate();
  frame=video.requestVideoFrameCallback(draw);
  const watchdog=window.setInterval(()=>{
    if (performance.now()-lastFrame>5500 || video.paused || video.ended) halt('stalled');
  },750);
  return ()=>{
    closed=true;
    clearInterval(watchdog);
    video.cancelVideoFrameCallback(frame);
    video.removeEventListener('resize',moved);
    document.removeEventListener('visibilitychange',onHide);
    m.off('zoomstart',hide).off('zoomend',show).off('viewreset resize moveend',locate);
    node.remove();
    node.width=node.height=0;
    if (base) { base.options.maxZoom=baseMax; base.options.maxNativeZoom=baseNative; }
    if (m.options.maxZoom!==prevMax) m.setMaxZoom(prevMax!);
    if (m.getZoom()>m.getMaxZoom()) m.setZoom(m.getMaxZoom(),{animate:false});
  };
}
