import { useEffect, useMemo, useRef, useState } from 'react';
import { del, get, update } from 'idb-keyval';
import { archiveHubs, captureRow, isCapture, quarter, utcDay, type Capture } from '../../shared/archive';
import { parseTaf } from '../../shared/taf';
import type { Summary } from '../overview';
import type { Feed, FeedKey } from '../store';
import { callWindow } from './schedule';
import { wxSlots } from './impactWx';
import type { Snapshot } from './impactHistory';

type Feeds = Record<FeedKey,Feed<any>>;
type Remote = { mode:'private'|'cache'|'local'; points:Capture[]; unavailable:boolean; loading:boolean };
const empty:Remote = {mode:'local',points:[],unavailable:false,loading:false};
const day = 86400000;
const keyFor=(demo:boolean)=>'vigie.archive.4.'+(demo?'demo':'live');

export function localArchive(sites:Summary[],feeds:Feeds,at:number):Capture|null {
  const rows=archiveHubs.flatMap(id=>{
    const r=sites.find(s=>s.v.icao===id);
    if(!r) return [];
    const entry=r.includeDemand && !r.d.stale && !feeds.demand.error ? feeds.demand.data?.airports?.[id] : undefined;
    const row=captureRow(id,at,{
      entry,taf:r.old.includes('TAF')?null:r.v.taf,metar:r.old.includes('METAR')?null:r.v.metar,
      bulletins:r.v.atis&&!r.old.includes('ATIS')?[r.v.atis]:[],
    });
    return row ? [row] : [];
  });
  return rows.length ? {at,source:'local',rows} : null;
}

export function appendLocal(prev:unknown, next:Capture):Capture[] {
  const group=(t:number)=>Math.floor(t/quarter);
  const points:Capture[] = Array.isArray(prev)?prev.filter(p=>isCapture(p)&&p.source==='local'&&
    next.at-p.at<=2*day&&p.at<=next.at&&group(p.at)!==group(next.at)):[];
  return [...points,next].slice(-192);
}

// A pre-call sample is useful, but it must retain its own timestamp and never appear as a call-time reading.
export function previousCall(points:Capture[],last:number):Snapshot|null {
  const point=points.filter(p=>p.source==='server' && p.at<=last+59000 && p.at>=last-quarter)
    .sort((a,b)=>Math.abs(a.at-last)-Math.abs(b.at-last))[0];
  if(!point) return null;
  const start=Math.floor(point.at/quarter)*quarter;
  const rows=point.rows.map(r=>{
    const taf=r.taf ? parseTaf(r.taf,new Date(point.at)) : null;
    const wx=wxSlots({v:{icao:r.id,taf},missing:[],old:[]} as unknown as Summary,start,48);
    const slots=new Map(r.slots.map(s=>[s.at,s]));
    return {id:r.id,config:r.config,slots:wx.map(({at,main,conditional})=>({
      at,main,conditional,demand:slots.get(at)?.demand??null,fsm:slots.get(at)?.fsm??null,
    }))};
  });
  return {at:point.at,call:last,rows};
}

export function useArchive(sites:Summary[],feeds:Feeds,ready:boolean,demo:boolean,now:number,settled:boolean,visible:boolean) {
  const key=keyFor(demo);
  const [local,setLocal]=useState<Capture[]>([]);
  const [remote,setRemote]=useState<Remote>(empty);
  const [limited,warn]=useState(false);
  const [selectedDay,selectDay]=useState('');
  const last=useRef(-1);
  const period=Math.floor(now/quarter);
  const generation=useRef(0);
  const show=ready && !demo && visible;
  const chosen=selectedDay || utcDay(now);
  useEffect(()=>{
    function reset(){
      generation.current++;
      last.current=Math.floor(Date.now()/quarter);
      setLocal([]);selectDay('');setRemote(empty);
      for (const value of [false,true]) void del(keyFor(value)).catch(()=>warn(true));
    }
    const epoch=++generation.current;
    if(!ready) { setLocal([]);setRemote(empty);last.current=-1;selectDay(''); }
    else void get<Capture[]>(key).then(list=>{
      if(epoch===generation.current && Array.isArray(list)) {
        const valid=list.filter(p=>isCapture(p)&&p.source==='local'&&Date.now()-p.at<=2*day && p.at<=Date.now());
        setLocal(current=>current.reduce((a,v)=>appendLocal(a,v),valid));
      }
    }).catch(()=>warn(true));
    window.addEventListener('vigie:reset-shift',reset);
    return ()=>{generation.current++;window.removeEventListener('vigie:reset-shift',reset)};
  },[key,ready]);
  useEffect(()=>{
    if(!ready || !settled || period===last.current) return;
    const point=localArchive(sites,feeds,Date.now());
    if(!point || !isCapture(point)) return;
    last.current=period;
    setLocal(prev=>appendLocal(prev,point));
    void update<Capture[]>(key,prev=>appendLocal(prev,point)).catch(()=>warn(true));
  },[period,ready,settled,key,sites,feeds]);
  useEffect(()=>{
    if(!show) return;
    const abort=new AbortController();
    const cutoff=window.setTimeout(()=>abort.abort(),14000);
    let cancelled=false;
    setRemote(r=>({...r,loading:true}));
    const suffix=selectedDay ? '&day='+encodeURIComponent(selectedDay) : '';
    fetch('/api/health?what=archive'+suffix,{cache:'no-store',signal:abort.signal}).then(async response=>{
      if(!response.ok) throw Error('archive');
      const j=await response.json();
      if(!['private','cache'].includes(j.mode)||!Array.isArray(j.points)||
        j.points.some((p:unknown)=>!isCapture(p)||p.source!=='server')) throw Error('archive format');
      if(!cancelled) setRemote({mode:j.mode,points:j.points,unavailable:!!j.partial,loading:false});
    }).catch(()=>{if(!cancelled) setRemote(r=>({...r,unavailable:true,loading:false}));}).finally(()=>clearTimeout(cutoff));
    return ()=>{cancelled=true;clearTimeout(cutoff);abort.abort()};
  },[show,period,selectedDay]);
  const points=useMemo(()=>!ready?[]:[...local,...remote.points].filter(p=>p.at<=Date.now())
    .sort((a,b)=>b.at-a.at),[ready,local,remote.points]);
  const weather=useMemo(()=>points.flatMap(p=>p.rows.map(({id,taf,metar})=>({id,taf,metar,at:p.at}))),[points]);
  const callAt=callWindow(now).last;
  const call=useMemo(()=>ready?previousCall(remote.points,callAt):null,[remote.points,ready,callAt]);
  return {...remote,points,weather,call,limited,selectedDay,chosen,selectDay};
}
