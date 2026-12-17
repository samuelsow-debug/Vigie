import { matchingPatches, referenceFor, registerImage, type XY } from './airSitRegistration';
import { getProfile, restoredPoints } from './airSitProfile';
import { patches, type AlignedImage } from './airSitVideo';

export type Decision = {mode:'reuse'|'review';image:AlignedImage} | {mode:'manual'|'unreadable'};

// Run once on a new tab, airport or explicit retry. An unconfirmed detection can
// only open review. Require two fresh frames before restoring a saved layout.
export function checkAlignment(video:HTMLVideoElement,site:string,done:(result:Decision)=>void) {
  const ref=referenceFor(site);
  const width=video.videoWidth, height=video.videoHeight;
  let worker:Worker|undefined, frame=0, closed=false;
  const timer=window.setTimeout(()=>finish({mode:'manual'}),4600);
  function cancel() {
    closed=true;
    window.clearTimeout(timer);
    worker?.terminate();
    if(frame) video.cancelVideoFrameCallback(frame);
  }
  function finish(result:Decision) {
    if(closed) return;
    cancel();
    done(result);
  }
  const valid=()=>!closed && !document.hidden && !video.paused && !video.ended &&
    video.readyState>=2 && video.videoWidth===width && video.videoHeight===height;
  function verify(marks:XY[],samples:Uint8Array[],mode:'reuse'|'review') {
    const fit=ref && registerImage(ref.marks,marks,width,height);
    if(!fit || !valid()) return finish({mode:'manual'});
    frame=video.requestVideoFrameCallback(()=>{
      if (!valid()) return finish({mode:'manual'});
      try {
        const current=patches(video,marks);
        // The live viewer can tolerate one passing label, but all three landmarks
        // must be visible and unchanged for automatic registration.
        if(!matchingPatches(samples,current,3)) return finish({mode:'manual'});
        finish({mode,image:{site,marks,fit,samples:current}});
      } catch { finish({mode:'unreadable'}); }
    });
  }

  frame=video.requestVideoFrameCallback(()=>{
    if(!valid() || !ref) return finish({mode:'manual'});
    try {
      const saved=getProfile(site);
      const restored=saved && restoredPoints(saved,width,height,pts=>patches(video,pts));
      if(restored) return verify(restored,patches(video,restored),'reuse');

      // Ignore the toolbar and limit both memory and work on high-DPI displays.
      const scale=Math.min(1,960/Math.max(width,height));
      const c=document.createElement('canvas');
      const w=c.width=Math.round(width*scale), h=c.height=Math.round(height*scale);
      const ctx=c.getContext('2d',{willReadFrequently:true});
      if(!ctx) return finish({mode:'unreadable'});
      ctx.drawImage(video,0,height*.2,width,height*.8,0,h*.2,w,h*.8);
      const rgba=ctx.getImageData(0,0,w,h).data;
      const grey=new Uint8Array(w*h);
      for(let i=0;i<grey.length;i++) grey[i]=(rgba[i*4]+2*rgba[i*4+1]+rgba[i*4+2])/4;
      worker=new Worker(new URL('./airSitDetect.worker.ts',import.meta.url),{type:'module'});
      worker.onerror=()=>finish({mode:'manual'});
      worker.onmessage=({data}:{data:XY[]|null})=>{
        if(!valid() || !data) return finish({mode:'manual'});
        try {
          const marks=data.map(p=>({x:p.x*width/w,y:p.y*height/h}));
          verify(marks,patches(video,marks),'review');
        } catch { finish({mode:'unreadable'}); }
      };
      worker.postMessage({site,grey,w,h},[grey.buffer]);
    } catch { finish({mode:'manual'}); }
  });
  return cancel;
}
