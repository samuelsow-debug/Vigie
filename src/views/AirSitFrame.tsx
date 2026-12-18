import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AIRSIT_URL } from '../extLinks';
import { useT } from '../i18n';
import { Guide, type MapTarget } from './AirSitImage';
import { AirSitContrast } from './AirSitContrast';
import { detectSnapshot } from './airSitSnapshot';
import { referenceFor, type XY } from './airSitRegistration';
import { forgetFrame, frameCrop, frameFit, frameHeight, framePoint, frameProposal, frameWidth, insideFrame, placeFrame, saveFrame } from './airSitFrameFit';
import './airSitFrame.css';

export type FrameMode='browse'|'setup'|'review'|'placed';
type Props=MapTarget & {mode:FrameMode; change:(mode:FrameMode)=>void; link:ReactNode};

export function AirSitFrame({site,map,base,mode,change,link}:Props) {
  const t=useT();
  const ref=useMemo(()=>referenceFor(site),[site]);
  const screen=useRef<HTMLDivElement>(null), plane=useRef<HTMLDivElement>(null);
  const source=useRef<HTMLIFrameElement>(null);
  const [loaded,ready]=useState(false);
  const [points,setPoints]=useState<XY[]>([]);
  const [kind,kindOf]=useState<'guide'|'manual'|'saved'|'snapshot'>('manual');
  const [scan,showScan]=useState<boolean|null>(null);
  const [reading,setReading]=useState(false);
  const capture=useRef<HTMLInputElement>(null);
  const generation=useRef(0);
  const [warning,warn]=useState('');
  const [opacity,setOpacity]=useState(68);
  const [saveFailed,setSaveFailed]=useState(false);
  const [airport,confirmSite]=useState('');
  const fit=useMemo(()=>ref && frameFit(ref,points),[ref,points]);
  const browse=mode==='browse', checking=mode==='review', fixed=checking || mode==='placed';
  const placed=!!(mode==='placed' && map && fit && airport===site);
  // Compute the alignment as soon as the embedded view opens. Its contents
  // are isolated, so leave AirSit interactive until the user chooses to overlay it.
  const proposal=useMemo(()=>mode==='setup' && ref ? frameProposal(site) : null,[mode,ref,site]);
  const autoFit=useMemo(()=>ref && proposal && frameFit(ref,proposal.points),[ref,proposal]);
  // Never include the Vigie runway guides in an image used for detection.
  // The four registration marks belong to the outside frame only.
  const scanning=!!(ref && loaded && mode==='setup' && (scan ?? !autoFit));
  const axes=checking ? fit : loaded && !scanning ? autoFit : null;

  useLayoutEffect(()=>{
    showScan(null);setReading(false);
    return ()=>{generation.current++;};
  },[site,mode,map]);

  const reset=useCallback((reason='')=>{
    generation.current++;showScan(null);setReading(false);
    setPoints([]); confirmSite(''); warn(reason); kindOf('manual'); change('setup');
  },[change]);
  useLayoutEffect(()=>{
    if(!fixed) return;
    if(!map || !ref || airport!==site || document.hidden) {reset('frame.reset');return;}
    const hide=()=>{if(document.hidden) reset('frame.reset');};
    const offline=()=>reset('frame.disconnected');
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('offline',offline);
    return ()=>{
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('offline',offline);
    };
  },[airport,site,fixed,ref,map,reset]);

  const focus=useCallback(()=>{
    if(!map || !ref) return;
    map.stop();
    map.invalidateSize({animate:false,pan:false});
    map.fitBounds(ref.ends.map(p=>[p.lat,p.lon] as [number,number]),{padding:[55,78],maxZoom:16,animate:false});
  },[map,ref]);

  useLayoutEffect(()=>{
    const box=screen.current,node=plane.current;
    if(!box || !node || browse) return;
    if(placed && map && fit) {
      const remove=placeFrame(map,base,box,node,fit);
      focus();
      return remove;
    }
    const size=()=>{
      const k=Math.min(box.clientWidth/frameWidth,box.clientHeight/frameHeight);
      node.style.transform='translate('+(box.clientWidth-frameWidth*k)/2+'px,'+(box.clientHeight-frameHeight*k)/2+'px) scale('+k+')';
    };
    const watch=new ResizeObserver(size);
    watch.observe(box);size();
    return ()=>{watch.disconnect();node.style.removeProperty('transform');};
  },[browse,placed,map,base,fit,focus]);

  const read=async(file:File)=>{
    if(!scanning || !ref || !map || reading) return;
    const id=++generation.current;
    setReading(true);warn('');
    const result=await detectSnapshot(file,site).catch(()=>null);
    if(id!==generation.current) return;
    setReading(false);
    if(document.hidden || !navigator.onLine || !result || !frameFit(ref,result)){
      warn(!navigator.onLine?'frame.disconnected':'frame.scanError');return;
    }
    confirmSite(site);setPoints(result);kindOf('snapshot');
    setSaveFailed(false);change('placed');
  };
  const begin=(automatic:boolean)=>{
    if(!loaded || !ref || !map || !proposal || document.hidden) return;
    if(!navigator.onLine) {warn('frame.disconnected');return;}
    source.current?.blur();
    setPoints(proposal.points);kindOf(proposal.kind);confirmSite(site);warn('');
    setSaveFailed(false);
    change(automatic && autoFit ? 'placed' : 'review');
  };
  const mark=(ev:MouseEvent<SVGSVGElement>)=>{
    if(!ref || points.length===3) return;
    const box=ev.currentTarget.getBoundingClientRect();
    const p={x:(ev.clientX-box.x)*frameWidth/box.width,y:(ev.clientY-box.y)*frameHeight/box.height};
    if(!insideFrame(p)) {warn('image.edge');return;}
    const next=[...points,p];
    if(next.length===3 && !frameFit(ref,next)) {warn('image.geometry');return;}
    setPoints(next);warn('');
  };
  const apply=()=>{
    if(!checking || !fit || !map || airport!==site || document.hidden) return;
    if(!navigator.onLine) {reset('frame.disconnected');return;}
    setSaveFailed(!saveFrame(site,points)); warn('');change('placed');
  };
  const manual=()=>{setPoints([]);kindOf('manual');warn('');};
  const crop=frameCrop;
  const clip='inset('+[crop.top,frameWidth-crop.right,frameHeight-crop.bottom,crop.left].join('px ')+'px round 14px)';
  return <>
    <div ref={screen} className={'as-screen'+(browse?'':' as-board')+(placed?' as-frame-layer':'')} data-frame={mode}>
      <div ref={plane} className="as-plane" style={browse?undefined:{width:frameWidth,height:frameHeight,opacity:placed?opacity/100:1,clipPath:placed?clip:undefined}}>
        <iframe ref={source} title={t('site.source')} src={AIRSIT_URL} referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin allow-forms" allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'"
          inert={fixed || reading} tabIndex={fixed || reading?-1:undefined}
          onLoad={()=>{ready(true);if(fixed || reading) reset('frame.reset');}} />
        {scanning && <div aria-hidden="true" className="as-corners">
          {[192,1040].map(y=>[24,1076].map(x=><i key={x+'-'+y} style={{left:x-8,top:y-8}}/>))}
        </div>}
        {(checking || axes) && ref && <svg viewBox={'0 0 '+frameWidth+' '+frameHeight} className={checking?'as-frame-target':'as-frame-axes'} role="img"
          aria-label={t('frame.target')} onClick={checking?mark:undefined}>
          {checking && <>
            <rect width={frameWidth} height={frameHeight} fill="transparent"/>
            <rect x={crop.left} y={crop.top} width={crop.right-crop.left} height={crop.bottom-crop.top}
              fill="none" stroke="#b8d8df" strokeDasharray="10 9" strokeWidth="2" opacity=".7"/>
          </>}
          {axes && ref.lines.map(([p,q])=>{
            const a=framePoint(axes,p),b=framePoint(axes,q);
            return <line key={p.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#56ffe4" strokeDasharray="12 9" strokeWidth="3"/>;
          })}
          {checking && points.map((p,i)=><g key={i} transform={'translate('+p.x+' '+p.y+')'}>
            <circle r="14" fill="none" stroke="#052331" strokeWidth="8"/>
            <circle r="14" fill="none" stroke="#56ffe4" strokeWidth="4"/>
            <text y="-22" fontSize="21" textAnchor="middle" stroke="#052331" fill="white" strokeWidth="5" paintOrder="stroke">{ref.marks[i]?.id}</text>
          </g>)}
        </svg>}
      </div>
    </div>
    {browse ? <footer>{t('site.signin')} {link}</footer>
    : placed ? <footer className="as-frame-tools">
      <div role="status"><b>{site} · {t('frame.visual')}</b>
        {t('frame.limit')} {saveFailed && t('image.memory.unavailable')}</div>
      <AirSitContrast onLevel={setOpacity}/>
      {kind==='snapshot' && <button type="button" className="btn btn-sm as-save-scan" onClick={()=>{
        if(saveFrame(site,points)){kindOf('saved');setSaveFailed(false);}else setSaveFailed(true);
      }}>{t('frame.keep')}</button>}
      <button className="btn btn-sm" onClick={focus}>{t('image.center')}</button>
      <button className="btn btn-sm as-select" onClick={()=>reset()}>{t('frame.return')}</button>
    </footer>
    : checking && ref ? <footer className="as-frame-tools">
      {!fit && <Guide refData={ref} index={points.length}/>}
      <div role="status">
        <b>{site} · {fit?t(`frame.${kind}`):t('frame.tap',{n:points.length+1,id:ref.marks[points.length]?.id})}</b>
        {warning?<span className="as-err">{t(warning)}</span>:t(fit?'frame.review':'image.instruct')}
      </div>
      <div className="as-choices">
        {fit && <button className="btn btn-sm as-select" onClick={apply}>{t('image.place')}</button>}
        {kind!=='manual'?<button className="btn btn-sm" onClick={manual}>{t('image.manual')}</button>
          : points.length>0 && <button className="btn btn-sm" onClick={()=>{setPoints(points.slice(0,-1));warn('');}}>{t('image.undo')}</button>}
        {kind==='saved' && <button className="linkish as-forget" onClick={()=>{if(forgetFrame(site)) manual();else warn('image.forgetFailed');}}>{t('image.forget',{site})}</button>}
        <button className="btn btn-sm" onClick={()=>reset()}>{t('frame.adjust')}</button>
      </div>
    </footer>
    : <footer className="as-frame-tools">
      <div role="status"><b>{site} · {t(scanning?'frame.scan':autoFit?'frame.auto':'frame.source')}</b>
        {warning && <span className="as-err">{t(warning)} </span>}
        {t(scanning?'frame.scanHelp':autoFit?'frame.autoHelp':ref?'frame.prepare':'frame.site',{site})}
      </div>
      {scanning && <>
        <input type="file" ref={capture} className="as-file" hidden accept="image/png,image/jpeg,image/webp"
          aria-label={t('frame.import')} onChange={e=>{
            const file=e.currentTarget.files?.[0];e.currentTarget.value='';
            if(file) void read(file);
          }}/>
        <button type="button" className="btn btn-sm as-select as-import" disabled={!map || reading}
          onClick={()=>capture.current?.click()}>{t(reading?'frame.processing':'frame.import')}</button>
      </>}
      {ref && (!scanning || !autoFit) && <button className={'btn btn-sm '+(scanning?'as-align-manual':'as-select')} disabled={!map || !loaded || reading} onClick={()=>begin(true)}>
        {t(autoFit?'frame.overlay':'frame.align',{site})}
      </button>}
      {autoFit && loaded && <>
        <button type="button" className="btn btn-sm as-scan" disabled={reading} onClick={()=>{showScan(!scanning);warn('');}}>
          {t(scanning?'frame.guides':'frame.scan')}
        </button>
        {!scanning && <button className="btn btn-sm as-frame-edit" disabled={!map} onClick={()=>begin(false)}>{t('frame.edit')}</button>}
      </>}
      <button className="btn btn-sm" onClick={()=>change('browse')}>{t('site.split')}</button>
    </footer>}
  </>;
}
