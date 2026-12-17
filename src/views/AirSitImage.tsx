import { checkAlignment } from './airSitAuto';
import { getProfile, saveProfile, forgetProfile } from './airSitProfile';
import { useLayoutEffect, useMemo, useRef, useState, type RefObject, type MouseEvent } from 'react';
import type L from 'leaflet';
import { useT } from '../i18n';
import { matchingPatches, referenceFor, registerImage, type XY } from './airSitRegistration';
import { patches, placeImage, type AlignedImage } from './airSitVideo';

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
  const [enabled,setEnabled]=useState(false);
  const [align,setAlign]=useState(false);
  const [checking,setChecking]=useState(true);
  const [suggested,setSuggested]=useState(false);
  const [memory,setMemory]=useState<'none'|'saved'|'restored'|'unavailable'>('none');
  const resume=useRef(false);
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
    setChecking(false); setSuggested(false); resume.current=false;
  };
  const retry=()=>{clear();setChecking(true);};
  const forget=()=>{
    if(!forgetProfile(site)) {warn('forgetFailed');return;}
    clear(); setMemory('none');
  };
  const begin=()=>{
    const v=video.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    clear(); setAlign(true);
    geometry.current={w:v.videoWidth,h:v.videoHeight};
    setSize(geometry.current);
  };
  const focus=()=>{
    if (!map || !refData) return;
    map.invalidateSize({animate:false,pan:false});
    map.fitBounds(refData.ends.map(p=>[p.lat,p.lon] as [number,number]),{padding:[60,72],maxZoom:16,animate:false});
  };
  useLayoutEffect(()=>{
    clear();
    setMemory(getProfile(site)?'saved':'none');
    setChecking(!paused);
  },[site,paused]);

  useLayoutEffect(()=>{
    const visible=()=>{
      if (!document.hidden && resume.current) retry();
    };
    document.addEventListener('visibilitychange',visible);
    return ()=>document.removeEventListener('visibilitychange',visible);
  },[]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(()=>{
    if(!checking || !refData || !enabled || !map || paused || !video.current) return;
    if(document.hidden) {resume.current=true;setChecking(false);return;}
    return checkAlignment(video.current,site,result=>{
      setChecking(false);
      if(result.mode==='reuse'){
        setMemory('restored'); setActive(result.image); splitView.current();
      } else if(result.mode==='review') {
        const {fit,marks,samples}=result.image;
        geometry.current={w:fit.width,h:fit.height};
        setSize(geometry.current);
        setPoints(marks); probe.current=samples;
        setSuggested(true); setAlign(true);
      } else {
        resume.current=result.mode==='manual';
        warn(result.mode==='unreadable'?'unreadable':getProfile(site)?'different':'missing');
      }
    });
  },[site,map,refData,enabled,paused,checking]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(()=>{
    if (!active || !map || !video.current || active.site!==site || paused) return;
    const fail=(reason:string)=>{
      clear(); warn(reason);
      resume.current=reason==='stalled' && document.hidden;
    };
    try {
      const remove=placeImage(map,video.current,active,base,fail);
      const tick=requestAnimationFrame(focus);
      return ()=>{ cancelAnimationFrame(tick); remove(); };
    } catch { fail('unreadable'); }
  },[active,map,base,site,paused]); // eslint-disable-line react-hooks/exhaustive-deps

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
      setMemory(saveProfile(site,size.w,size.h,points,probe.current)?'saved':'unavailable');
      setActive({fit,site,marks:points,samples:probe.current}); setAlign(false); split();
    } catch { clear();warn('unreadable'); }
  };
  const resize=()=>{
    const v=video.current;
    setEnabled(!!v?.videoWidth && typeof v.requestVideoFrameCallback==='function');
    if (align) {clear();warn('moved');}
  };

  const remembered=memory==='saved' || memory==='restored';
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
        {memory!=='none' && <span className="as-memory">{t(`image.memory.${memory}`)}</span>}
      </span>
      <label>{t('map.opacity')} <input type="range" min={15} max={92} value={opacity} onChange={ev=>setOpacity(+ev.target.value)}/></label>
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
        {checking && !paused && <b role="status">{t('image.checking',{site})}</b>}
        <span>{t('image.setup',{site})}</span>
        <div className="as-choices">
          {!checking && <button className="btn btn-sm as-select" disabled={paused} onClick={retry}>{t('image.retry')}</button>}
          <button className="btn btn-sm" disabled={paused} onClick={begin}>{t('image.align',{site})}</button>
          {forgetButton}
        </div>
      </> : <span>{t('site.controlling')} {t(refData?'site.independent':'image.site')}</span>}
    </footer>}
  </>;
}
