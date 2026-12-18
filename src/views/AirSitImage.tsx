import { AirSitContrast } from './AirSitContrast';
import { checkAlignment } from './airSitAuto';
import { getProfile, saveProfile, forgetProfile } from './airSitProfile';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject, type MouseEvent } from 'react';
import type L from 'leaflet';
import { useT } from '../i18n';
import { matchingPatches, referenceFor, registerImage, type XY } from './airSitRegistration';
import { canResume, patches, placeImage, type AlignedImage, type MapWatch } from './airSitVideo';

export type MapTarget = { map:L.Map|null; base:L.TileLayer|null; site:string };

export function Guide({refData,index}:{refData:NonNullable<ReturnType<typeof referenceFor>>;index:number}) {
  const xs=refData.ends.map(p=>p.x), ys=refData.ends.map(p=>p.y);
  const x=Math.min(...xs), y=Math.min(...ys), width=Math.max(...xs)-x,height=Math.max(...ys)-y;
  const k=Math.min(107/width,62/height);
  const pos=(p:XY)=>({x:65+(p.x-x-width/2)*k,y:40+(p.y-y-height/2)*k});
  const target=refData.marks[index];
  return <svg className="as-guide" aria-hidden="true" viewBox="0 0 130 80">
    {refData.lines.map(([a,b])=><line key={a.id} x1={pos(a).x} y1={pos(a).y} x2={pos(b).x} y2={pos(b).y} stroke="currentColor" strokeWidth={3.5}/>)}
    {target && <circle cx={pos(target).x} cy={pos(target).y} r="6" fill="var(--accent)" stroke="var(--panel)" strokeWidth="2"/>}
  </svg>;
}

export function AirSitImage({video,site,map,base,paused,onError,split}:MapTarget & {
  video:RefObject<HTMLVideoElement|null>; paused:boolean; onError:()=>void; split:()=>void;
}) {
  const t=useT();
  const refData=useMemo(()=>referenceFor(site),[site]);
  const [source,setSource]=useState({w:0,h:0});
  const enabled=!!source.w && !!source.h;
  const [align,setAlign]=useState(false);
  const [checking,setChecking]=useState(true);
  const [suggested,setSuggested]=useState(false);
  const [memory,setMemory]=useState<'none'|'saved'|'restored'|'automatic'|'unavailable'>('none');
  const [hidden,setHidden]=useState(document.hidden);
  // A null search means the operator took control. Visibility, unmute and
  // resize can resume a pending search, never undo an explicit stop.
  const [search,setSearch]=useState<{delay:number}|null>({delay:0});
  const watch=useRef<MapWatch>({});
  const viewport=useRef<{center:L.LatLng;zoom:number}|null>(null);
  const splitView=useRef(split);
  useLayoutEffect(()=>{splitView.current=split;},[split]);
  const [points,setPoints]=useState<XY[]>([]);
  const [warning,warn]=useState('');
  const [active,setActive]=useState<AlignedImage|null>(null);
  const [opacity,setOpacity]=useState(68);
  const probe=useRef<Uint8Array[]>([]);
  const geometry=useRef({w:0,h:0});
  const [size,setSize]=useState({w:0,h:0});
  const clear=()=>{
    setPoints([]); warn(''); setActive(null); probe.current=[]; setAlign(false);
    setChecking(false); setSuggested(false); setSearch(null);
  };
  const retry=()=>{clear(); watch.current={}; setSearch({delay:0});};
  const forget=()=>{
    clear();
    if(!forgetProfile(site)) {warn('forgetFailed');return;}
    setMemory('none');
  };
  const begin=()=>{
    const v=video.current;
    clear();
    if (!v || !v.videoWidth || !v.videoHeight) return;
    setAlign(true);
    geometry.current={w:v.videoWidth,h:v.videoHeight};
    setSize(geometry.current);
  };
  const inspect=()=>{
    if(!active) return;
    const {fit,marks,samples}=active;
    clear();
    geometry.current={w:fit.width,h:fit.height};
    setSize(geometry.current);
    setPoints(marks); probe.current=samples;
    setSuggested(true); setAlign(true);
  };
  const focus=()=>{
    if (!map || !refData) return;
    map.invalidateSize({animate:false,pan:false});
    map.fitBounds(refData.ends.map(p=>[p.lat,p.lon] as [number,number]),{padding:[60,72],maxZoom:16,animate:false});
  };
  useLayoutEffect(()=>{
    viewport.current=null;
    retry();
    setMemory(getProfile(site)?'saved':'none');
  },[site]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(()=>{
    const visible=()=>setHidden(document.hidden);
    document.addEventListener('visibilitychange',visible);
    return ()=>document.removeEventListener('visibilitychange',visible);
  },[]);

  const wait=(reason:string)=>{
    setChecking(false); setActive(null);
    setMemory(getProfile(site)?'saved':'none');
    warn(watch.current.stalled?'stalled':reason);
    setSearch(prev=>({delay:Math.min(3600,prev?.delay?prev.delay*2:600)}));
  };
  useLayoutEffect(()=>{
    if(!search || !refData || !enabled || !map || paused || hidden || !video.current) return;
    const player=video.current;
    let cancel:(()=>void)|undefined;
    const timer=window.setTimeout(()=>{
      setChecking(true);
      cancel=checkAlignment(player,site,result=>{
        if(!('image' in result)){
          if(result.mode==='unreadable'){ clear();warn('unreadable');return; }
          return wait(getProfile(site)?'different':'missing');
        }
        try {
          if(!canResume(watch.current,player,result.image.fit)) return wait('stalled');
        } catch { clear(); warn('unreadable');return; }
        clear();
        setMemory(result.mode==='reuse'?'restored':'automatic');
        setActive(result.image); splitView.current();
      });
    },search.delay);
    return ()=>{window.clearTimeout(timer);cancel?.();};
  },[site,map,refData,source,enabled,paused,hidden,search,video]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(()=>{
    if (!active || !map || !video.current || active.site!==site) return;
    const fail=(reason:string)=>{
      if(reason==='unreadable'){ clear(); warn(reason); return; }
      wait(reason);
    };
    if(paused || hidden) {
      watch.current.stalled=true;
      fail('stalled');
      return;
    }
    try {
      const remove=placeImage(map,video.current,active,base,fail,watch.current);
      const tick=requestAnimationFrame(()=>{
        const prior=viewport.current;
        if(!prior) focus();
        else {
          map.invalidateSize({animate:false,pan:false});
          map.setView(prior.center,prior.zoom,{animate:false});
        }
      });
      return ()=>{
        cancelAnimationFrame(tick);
        // Leaflet will clamp the zoom when the temporary layer is removed.
        viewport.current={center:map.getCenter(),zoom:map.getZoom()};
        remove();
      };
    } catch { fail('unreadable'); }
  },[active,map,base,site,paused,hidden,video]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(()=>{
    if (!active || !map) return;
    const container=map.getContainer();
    container.style.setProperty('--as-opacity',String(opacity/100));
    return ()=>{container.style.removeProperty('--as-opacity');};
  },[map,active,opacity]);

  const mark=(ev:MouseEvent<SVGSVGElement>)=>{
    const player=video.current, matrix=ev.currentTarget.getScreenCTM();
    if (!refData || !player || !matrix || paused || points.length>=3) return;
    const {w,h}=geometry.current;
    const p=new DOMPoint(ev.clientX,ev.clientY).matrixTransform(matrix.inverse());
    if (p.x<w*.02 || p.x>w*.98 || p.y<h*.2 || p.y>h*.98) {warn('edge');return;}
    const next=[...points,{x:p.x,y:p.y}];
    try {
      if (w!==player.videoWidth || h!==player.videoHeight) { clear(); warn('moved'); return; }
      const [sample]=patches(player,[p]);
      const samples=[...probe.current,sample];
      if (next.length===3) {
        const fit=registerImage(refData.marks,next,w,h);
        if (!fit) {warn('geometry');return;}
        if (!matchingPatches(samples,patches(player,next))) {warn('detail');return;}
      }
      probe.current=samples; setPoints(next); warn('');
    } catch { clear(); warn('unreadable'); }
  };
  const apply=()=>{
    const fit=refData && registerImage(refData.marks,points,size.w,size.h);
    if (!fit || !map || !video.current || !refData || paused) return;
    const player=video.current;
    try {
      if (document.hidden || player.paused || player.videoWidth!==size.w || player.videoHeight!==size.h ||
          !matchingPatches(probe.current,patches(player,points),3)) {
        clear(); warn('moved'); return;
      }
      watch.current={};
      setMemory(saveProfile(site,size.w,size.h,points,probe.current)?'saved':'unavailable');
      setActive({fit,site,marks:points,samples:probe.current}); setAlign(false); split();
    } catch { clear();warn('unreadable'); }
  };
  const resize=()=>{
    const v=video.current;
    if(!v || typeof v.requestVideoFrameCallback!=='function') return;
    if(source.w===v.videoWidth && source.h===v.videoHeight) return;
    setSource({w:v.videoWidth,h:v.videoHeight});
    if (align) {clear();warn('moved');}
    else if(search && enabled) {setChecking(false);setSearch({delay:600});}
  };

  // A temporary auto-fit may have bypassed an older saved profile.
  const remembered=memory==='saved' || memory==='restored' || (!active && memory==='automatic' && !!getProfile(site));
  const forgetButton=remembered && <button className="linkish as-forget" onClick={forget}>{t('image.forget',{site})}</button>;
  return <>
    <div className={'as-screen'+(active?' as-minimized':'')+(align?' as-register':'')}>
      <video ref={video} muted autoPlay playsInline disablePictureInPicture disableRemotePlayback
        aria-label={t('site.video')} onError={onError} onResize={resize} onLoadedData={resize}/>
      {paused && <div className="as-paused" role="status">{t('site.paused')}</div>}
      {align && !paused && <svg className="as-target" viewBox={'0 0 '+size.w+' '+size.h} onClick={mark}
        aria-label={t('image.target')} role="img">
        <rect width={size.w} height={size.h*.2} fill="#07121fb0"/>
        <rect x={size.w*.02} y={size.h*.2} width={size.w*.96} height={size.h*.78} stroke="var(--accent)" fill="transparent" strokeDasharray="6,6" strokeWidth={2}/>
        {points.map((p,i)=><g key={i}>
          <circle cx={p.x} cy={p.y} r={size.w*.009} stroke="#092339" fill="none" strokeWidth={6}/>
          <circle cx={p.x} cy={p.y} r={size.w*.009} stroke="#50ffe1" fill="none" strokeWidth={3}/>
          <text x={p.x+size.w*.012} y={p.y} fontSize={size.w*.018} stroke="#092339" strokeWidth={4} fill="white" paintOrder="stroke">{refData?.marks[i].id}</text>
        </g>)}
      </svg>}
    </div>
    {active ? <footer className="as-image-controls">
      <span role="status"><b>{site} · {t('image.visual')}</b> {t('image.limit')}
        {memory==='automatic'?<span className="as-memory">{t('image.automatic')}</span>:memory!=='none' && <span className="as-memory">{t(`image.memory.${memory}`)}</span>}
      </span>
      <AirSitContrast onLevel={setOpacity}/>
      <button className="btn btn-sm as-inspect" onClick={inspect}>{t('image.inspect')}</button>
      <button className="btn btn-sm" onClick={focus}>{t('image.center')}</button>
      <button className="btn btn-sm" onClick={clear}>{t('image.remove')}</button>
    </footer> : align && refData ? <footer className="as-steps">
      <Guide refData={refData} index={points.length}/>
      <div aria-live="polite">
        <b>{site} · {points.length<3?t('image.pick',{n:points.length+1,id:refData.marks[points.length].id}):t(suggested?'image.suggested':'image.review')}</b>
        <div>{warning?t(`image.${warning}`):points.length<3?t('image.instruct'):t('image.remember')}</div>
      </div>
      <div className="as-choices">
        {points.length===3 && <button className="btn btn-sm as-select" onClick={apply}>{t('image.place')}</button>}
        {suggested ? <button className="btn btn-sm" onClick={begin}>{t('image.manual')}</button> : points.length>0 && <button className="btn btn-sm" onClick={()=>{setPoints(points.slice(0,-1));probe.current.pop();warn('');}}>{t('image.undo')}</button>}
        <button className="btn btn-sm" onClick={clear}>{t('image.cancel')}</button>
      </div>
    </footer> : <footer>
      {warning && <span role="status" className="as-err">{t(`image.${warning}`)}</span>}
      {refData && enabled && map ? <>
        {search && !paused && <b role="status">{checking?t('image.checking',{site}):t('image.waiting')}</b>}
        <span>{t('image.setup',{site})}</span>
        <div className="as-choices">
          {(!checking || warning) && <button className="btn btn-sm as-select" disabled={paused} onClick={retry}>{t('image.retry')}</button>}
          <button className="btn btn-sm" disabled={paused} onClick={begin}>{t('image.align',{site})}</button>
          {forgetButton}
        </div>
      </> : <span>{t('site.controlling')} {t(refData?'site.independent':'image.site')}</span>}
    </footer>}
  </>;
}
