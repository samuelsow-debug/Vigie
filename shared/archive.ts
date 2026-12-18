import type { DemandAirport } from './aadc';
import { arrivalRunways, departureRunways, selectArrivalBulletin } from './atis';
import type { AtisBulletin, Taf, Metar } from './types';

export const archiveHubs = ['CYUL','CYYZ','CYYC','CYVR'];
export const quarter = 900_000;
export const utcDay = (at:number) => new Date(at).toISOString().slice(0,10);

export type CaptureSlot = { at:number; demand:number|null; fsm:number|null; arrived:number|null };
export type CaptureRow = {
  id:string; taf:string; metar:string; config:string; atisAt:number|null; updated:number|null; slots:CaptureSlot[];
};
export type Capture = { at:number; source:'local'|'server'; rows:CaptureRow[] };
export type Entry = { ok?:boolean; stale?:boolean; covered?:boolean|null; fetchedAt?:string; data?:DemandAirport };
type Input = {taf?:Taf|null;metar?:Metar|null;bulletins?:AtisBulletin[];entry?:Entry};
const valid = (t:unknown):t is number => typeof t==='number' && Number.isSafeInteger(t) && t>0 && t<8.64e15;
const count = (v:unknown):v is number => typeof v==='number' && Number.isSafeInteger(v) && v>=0;
const rate = (v:unknown):v is number => typeof v==='number' && Number.isFinite(v) && v>=0 && v<=500;
const short = (v:unknown):v is string => typeof v==='string' && v.length<=5000;
export function isCapture(c: any): c is Capture {
  return c && valid(c.at) && ['local','server'].includes(c.source) &&
    Array.isArray(c.rows) && c.rows.length>0 && c.rows.length<=archiveHubs.length &&
    new Set(c.rows.map((r:any)=>r?.id)).size===c.rows.length &&
    c.rows.every((r:any)=> r && archiveHubs.includes(r.id) && [r.taf,r.metar,r.config].every(short) &&
      [r.atisAt,r.updated].every(t=>t===null || valid(t)) && Array.isArray(r.slots) && r.slots.length<=56 &&
      r.slots.every((s:any,i:number)=>s && valid(s.at) && s.at%quarter===0 && (!i || s.at>r.slots[i-1].at) &&
        (s.demand===null || count(s.demand)) && (s.fsm===null || rate(s.fsm)) &&
        (s.arrived===null || (count(s.arrived) && s.arrived===s.demand && s.at+quarter<=r.updated))));
}

function indexed<T extends {start:string}>(list:T[],unit:number) {
  const map=new Map<number,T|null>();
  for(const item of list) {
    const t=Date.parse(item.start), key=Math.floor(t/unit)*unit;
    map.set(key, t===key && !map.has(key) ? item : null);
  }
  return map;
}

// Keep only airport-level fields, never flight lists, private drafts, ATIS text, CPT or trial rates.
export function captureRow(id:string, at:number, {taf,metar,bulletins=[],entry:e}:Input):CaptureRow|null {
  if (!archiveHubs.includes(id) || !valid(at)) return null;
  const fresh=(t?:string,mins=10)=>!!t && Date.parse(t)<=at+60000 && Date.parse(t)>=at-mins*60000;
  const d=e?.data;
  const usable=d && d.icao===id && e?.ok && !e.stale && e.covered!==false &&
    fresh(e.fetchedAt) && !!d.updated && fresh(d.updated);
  const slots:CaptureSlot[]=[];
  let updated:number|null=null;
  if (usable) {
    updated=Date.parse(d.updated!);
    const buckets=indexed(d.buckets,quarter), rates=indexed(d.rates,4*quarter);
    const start=Math.floor(at/quarter)*quarter;
    for(let i=-8;i<48;i++){
      const time=start+i*quarter, bucket=buckets.get(time);
      const value=rates.get(Math.floor(time/(4*quarter))*4*quarter)?.aar;
      const demand=count(bucket?.total) ? bucket.total : null;
      const arrived=demand!=null && bucket?.status?.arrived===demand && time+quarter<=Math.min(at,updated) &&
        (demand===0 || bucket.raw?.Arrived===demand) ? demand : null;
      if(demand!=null || rate(value)) slots.push({at:time,demand,fsm:rate(value)?value:null,arrived});
    }
  }
  const selected=selectArrivalBulletin(bulletins.filter(b=>b.station===id && !b.stationMismatch &&
    ['aeroview','arinc','custom','fixture'].includes(b.source)),{now:new Date(at),staleMin:75}).selected;
  const b=selected && fresh(selected.broadcastTime??undefined,75) ? selected : null;
  const arr=b&&!b.arrInferred ? arrivalRunways(b).sort() : [], dep=b ? departureRunways(b).sort():[];
  const config=[arr.length && 'ARR '+arr.join('/'),dep.length && 'DEP '+dep.join('/')].filter(Boolean).join(' · ');
  const t=taf && taf.station===id && !taf.errors.length && Date.parse(taf.issued)<=at &&
    Date.parse(taf.validTo)>at && short(taf.raw) ? taf.raw : '';
  const m=metar && metar.station===id && fresh(metar.time,70) && !metar.errors.includes('missing observation time') &&
    short(metar.raw) ? metar.raw : '';
  if(!t && !m && !config && !slots.length) return null;
  return {id,taf:t,metar:m,atisAt:config && b ? Date.parse(b.broadcastTime!) : null,config,updated,slots};
}
