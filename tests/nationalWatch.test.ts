import { describe, expect, it } from 'vitest';
import type { TmiContext, TimedNotice } from '../shared/canadianTmi';
import type { Notam } from '../shared/types';
import type { Summary } from '../src/overview';
import { hubData } from '../src/shift/impact';
import { Q } from '../src/shift/impactCapacity';
import { type L } from '../src/shift/model';
import { nationalWatch } from '../src/shift/nationalWatch';

const now = Date.parse('2026-12-18T22:36Z');
const at = (i:number) => Date.parse('2026-12-18T22:45Z')+i*Q;
const iso = (i:number) => new Date(at(i)).toISOString();
const en:L=a=>a, fr:L=(_,b)=>b;

function hub(id='CYYZ') {
  const site = {
    v:{icao:id,closures:[]}, issues:[], missing:[], old:[],
    tmi:{health:'ok',checked:iso(-1),conflict:false,notices:[],restrictions:[]},
  } as unknown as Summary & { tmi:TmiContext };
  const h = {
    ...hubData(id,undefined,undefined,{},undefined,now),
    available:true, monitored:true, partial:false, config:'ARR 05 · DEP 06L', atisStamp:'ATIS 2220Z',
    observed:'METAR 2230Z · VFR 32010KT', taf:'2040Z', fetched:'2235Z', updated:'2234Z',
  };
  for (const p of h.points) Object.assign(p,{demand:8,fsm:40,manual:16,cpt:12,main:'VFR 32010KT',missing:false});
  const watch = (count=24,l=en)=>nationalWatch([h],[site],now,l,count)[0];
  return {h,site,watch};
}

describe('National watch',()=>{
  it('prioritises a published overage with a prevailing weather signal, including across midnight',()=>{
    const {h,watch}=hub();
    h.points[0].demand=19;
    for (const i of [4,5]) Object.assign(h.points[i],{main:'FM 2345Z IFR 32010KT 1SM -SN OVC004',hazard:true,demand:i+8});
    expect(watch()).toMatchObject({kind:'main',level:'high',from:at(4),until:at(6),peak:3,conditional:false,
      reason:'-SN · +3 ARR / 15 min',source:'TAF 2040Z · AADC 2234Z'});
  });

  it('preserves conditional timing and never treats a TEMPO alone as high',()=>{
    const {h,watch}=hub('CYVR');
    Object.assign(h.points[7],{possible:true,conditional:'PROB30 TEMPO 0030Z–0100Z 1SM FG VV003',demand:11});
    expect(watch(8,fr)).toMatchObject({level:'watch',from:at(7),until:at(8),kind:'conditional',conditional:true,
      reason:'PROB30 TEMPO FG · +1 ARR / 15 min'});
    h.points[7].demand=2;
    expect(watch()).toMatchObject({kind:'weather',level:'watch',conditional:true,peak:null});
  });

  it('keeps visibility and gusts as the driver when light rain is incidental',()=>{
    const {h,watch}=hub('CYUL');
    Object.assign(h.points[2],{possible:true,conditional:'TEMPO 2300Z–0100Z 3SM -RA BR OVC020'});
    expect(watch().reason).toBe('TEMPO 3SM');
    h.points[2].conditional='TEMPO 2300Z–0100Z 21014G29KT 5SM -RA';
    expect(watch().reason).toBe('TEMPO 21014G29KT');
  });

  it('shows only the selected horizon, never applying a manual or CPT rate',()=>{
    const {h,watch}=hub();
    Object.assign(h.points[8],{fsm:39,demand:10});
    expect(watch(8)).toMatchObject({kind:'none',level:'low',peak:null});
    expect(watch()).toMatchObject({kind:'demand',level:'watch',from:at(8),peak:0.25});
    h.points[8].demand=5;
    h.points[24].demand=20;
    expect(watch()).toMatchObject({kind:'none',level:'low'});
  });

  it('distinguishes stale data, missing sources, disabled demand and paused monitoring',()=>{
    const {h,site,watch}=hub();
    h.points[1].demand=25;
    h.stale=true;
    expect(watch()).toMatchObject({level:'gap',peak:null,gap:'Stale AADC'});
    h.stale=false;
    h.monitored=false;
    expect(watch(24,fr)).toMatchObject({level:'gap',peak:null,gap:'Demande hors suivi'});
    h.monitored=true;
    h.points[1].demand=null;
    site.missing=['ATIS'];
    expect(watch().gap).toContain('ATIS, AADC');
    h.available=false;
    expect(watch()).toMatchObject({level:'off',peak:null});
    expect(nationalWatch([h],[],now,en)[0].level).toBe('off');
  });

  it('keeps a measured demand peak visible when TAF coverage is absent',()=>{
    const {h,watch}=hub();
    Object.assign(h.points[0],{demand:11,missing:true,main:''});
    expect(watch()).toMatchObject({level:'watch',kind:'demand',source:'AADC 2234Z',gap:'Incomplete TAF'});
  });

  it('prioritises active programs but discards GDP conflicts, proposals, ended and out-of-scope notices',()=>{
    const {site,watch}=hub();
    const notice={icao:'CYYZ',kind:'GDP',number:'004',sent:iso(-1),start:iso(-1),until:iso(2),phase:'active'} as TimedNotice;
    site.tmi.notices=[notice];
    expect(watch()).toMatchObject({level:'high',reason:'GDP in effect',kind:'tmi',source:'ADV 004 2230Z',from:now,until:at(2)});
    site.tmi.conflict=true;
    expect(watch()).toMatchObject({level:'gap',gap:'GDP sources disagree'});
    site.tmi.conflict=false;
    site.tmi.notices=[{...notice,phase:'proposed'},{...notice,phase:'ended'},{...notice,icao:'CYUL'}];
    expect(watch().level).toBe('low');
    site.tmi.notices=[{...notice,phase:'scheduled',start:iso(1)}];
    expect(watch()).toMatchObject({level:'watch',from:at(1),reason:'GDP scheduled'});
    site.tmi.health='stale';
    expect(watch()).toMatchObject({level:'gap',gap:'Stale TMI'});
  });

  it('shows only applicable timed restrictions',()=>{
    const {site,watch}=hub();
    site.tmi.restrictions=[{location:'CYYZ',kind:'APREQ',phase:'scheduled',text:'APREQ',conditional:false,
      timed:true,start:iso(3),until:iso(7)}];
    expect(watch(8,fr)).toMatchObject({level:'watch',kind:'tmi',reason:'APREQ prévu'});
    site.tmi.restrictions[0].conditional=true;
    expect(watch().level).toBe('low');
  });

  it('rejects unparsed closure schedules and preserves estimated end uncertainty',()=>{
    const {site,watch}=hub();
    const item={kind:'N',id:'A0001/26',category:'RWY_CLOSURE',locations:['CYYZ'],relation:'AD',schedule:'test',
      scheduleParsed:false,subjects:['RWY 05/23'],intervals:[{start:iso(3),end:iso(4),estEnd:true}]} as Notam;
    site.v.closures=[item];
    expect(watch()).toMatchObject({kind:'none',level:'gap',gap:'Incomplete NOTAM'});
    item.scheduleParsed=true;
    expect(watch()).toMatchObject({kind:'closure',level:'watch',reason:'RWY 05/23 CLSD · EST',from:at(3),until:at(4)});
    site.old.push('NOTAM');
    expect(watch()).toMatchObject({level:'gap',gap:'Stale NOTAM'});
  });

  it('sorts priorities, covers gaps, and retains the critical signal’s source',()=>{
    const rows=['CYYZ','CYUL','CYYC','CYVR'].map(hub);
    rows[0].h.points[1].demand=14;
    rows[1].site.issues=[{code:'LIFR',level:'crit'}];
    rows[1].h.observed='METAR 2230Z · LIFR';
    rows[2].h.points[16].fsm=null;
    const ranked=nationalWatch(rows.map(r=>r.h),rows.map(r=>r.site),now,fr);
    expect(ranked.map(x=>x.id)).toEqual(['CYUL','CYYZ','CYYC','CYVR']);
    expect(ranked.map(x=>x.level)).toEqual(['high','watch','gap','low']);
    expect(ranked[0]).toMatchObject({kind:'current',source:'METAR 2230Z',from:now});
  });
});
