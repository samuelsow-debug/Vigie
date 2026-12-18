import { matchingPatches, referenceFor, registerImage, type XY } from './airSitRegistration';
import { getProfile, restoredPoints } from './airSitProfile';
import { patches, type AlignedImage } from './airSitVideo';

export type Decision = {mode:'reuse'|'automatic';image:AlignedImage} | {mode:'manual'|'unreadable'};

// Each attempt is bounded. A new layout must independently pass the whole-airport
// detector twice. A saved layout already has three user-approved signatures.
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
  const miss=()=>finish({mode:'manual'});
  function next(read:()=>void, previous:VideoFrameCallbackMetadata) {
    frame=video.requestVideoFrameCallback((_,meta)=>{
      if (!valid()) return miss();
      if (meta.presentedFrames<=previous.presentedFrames || meta.mediaTime<=previous.mediaTime)
        return next(read,previous);
      try { read(); } catch { finish({mode:'unreadable'}); }
    });
  }

  frame=video.requestVideoFrameCallback((_,first)=>{
    if(!valid() || !ref) return miss();
    try {
      const saved=getProfile(site);
      const restored=saved && restoredPoints(saved,width,height,pts=>patches(video,pts));
      if(restored) {
        const fit=registerImage(ref.marks,restored,width,height);
        if(!fit) return miss();
        const before=patches(video,restored);
        return next(()=>{
          const samples=patches(video,restored);
          if(!matchingPatches(before,samples,3)) return miss();
          finish({mode:'reuse',image:{site,marks:restored,fit,samples}});
        },first);
      }

      // Keep the exact reduced frame until the worker supplies its landmarks.
      // Never compare two samples taken from a later, unrelated video frame.
      const scale=Math.min(1,960/Math.max(width,height));
      const c=document.createElement('canvas');
      const w=c.width=Math.round(width*scale), h=c.height=Math.round(height*scale);
      const ctx=c.getContext('2d',{willReadFrequently:true});
      if(!ctx) return finish({mode:'unreadable'});
      const detector=worker=new Worker(new URL('./airSitDetect.worker.ts',import.meta.url),{type:'module'});
      detector.onerror=miss;
      const detect=(receive:(marks:XY[])=>void)=>{
        ctx.drawImage(video,0,height*.2,width,height*.8,0,h*.2,w,h*.8);
        const rgba=ctx.getImageData(0,0,w,h).data;
        const grey=new Uint8Array(w*h);
        for(let i=0;i<grey.length;i++) grey[i]=(rgba[i*4]+2*rgba[i*4+1]+rgba[i*4+2])/4;
        detector.onmessage=({data}:{data:XY[]|null})=>{
          if(!valid() || data?.length!==3) return miss();
          try { receive(data); } catch { finish({mode:'unreadable'}); }
        };
        detector.postMessage({site,grey,w,h},[grey.buffer]);
      };
      detect(points=>{
        const marks=points.map(p=>({x:p.x*width/w,y:p.y*height/h}));
        const fit=registerImage(ref.marks,marks,width,height);
        if(!fit) return miss();
        const before=patches(c,points);
        next(()=>{
          const native=patches(video,marks);
          detect(again=>{
            const tolerance=Math.min(2.5,fit.span*.006);
            if(again.some((p,i)=>Math.hypot(p.x*width/w-marks[i].x,p.y*height/h-marks[i].y)>tolerance) ||
              !matchingPatches(before,patches(c,points),3)) return miss();
            // The source can also move while the second worker pass runs.
            const samples=patches(video,marks);
            if(!matchingPatches(native,samples,3)) return miss();
            finish({mode:'automatic',image:{site,marks,fit,samples}});
          });
        },first);
      });
    } catch { miss(); }
  });
  return cancel;
}
