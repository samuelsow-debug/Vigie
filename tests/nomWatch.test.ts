import { describe, expect, it } from 'vitest';
import { hubData, type Hub } from '../src/shift/impact';
import { Q } from '../src/shift/impactCapacity';
import { restorePoint } from '../src/shift/impactHistory';
import { type L, type Site } from '../src/shift/model';
import { nationalWatch, type Watch } from '../src/shift/nationalWatch';
import { coordination, evidence, restoreVisit, visitChanges, visitSnapshot } from '../src/shift/nomWatch';

const now = Date.parse('2026-12-18T17:00:00Z');
const en: L = e=>e, fr: L = (_,f)=>f;
const site = (id='CYYZ') => ({ v:{icao:id}, old:[], missing:[], issues:[],
  tmi:{ notices:[], restrictions:[], checked:new Date(now).toISOString(), health:'ok' } } as unknown as Site);

function makeHub(id='CYYZ'):Hub {
  const h = hubData(id, undefined, undefined, {}, undefined, now);
  const points = h.points.map(p=>({...p, demand:10, fsm:48, main:'VFR P6SM', missing:false}));
  return {...h, points, available:true, monitored:true, atisStamp:'ATIS 1655Z', observed:'METAR 1655Z',
    taf:'1640Z',updated:'1659Z',config:'ARR 23 · DEP 23',
    snapshot:{id,config:'ARR 23 · DEP 23',slots:points}};
}

describe('NOM local comparison',()=>{
  it('keeps only the published series and expires on the 12-hour boundary',()=>{
    const h=makeHub();
    Object.assign(h.snapshot.slots[0],{plan:'internal',manual:22,cpt:30,raw:'private'});
    const raw=JSON.stringify(visitSnapshot([h],now));
    expect(raw).not.toMatch(/internal|manual|private|cpt/);
    expect(restorePoint(raw,now+47*Q)?.rows[0].slots[0].fsm).toBe(48);
    expect(restorePoint(raw,now+48*Q)).toBeNull();
    expect(restorePoint(raw,now-1)).toBeNull();
  });
  it('compares identical quarters and labels current source dates without leaking stale or missing values',()=>{
    const h=makeHub();
    const old=visitSnapshot([h],now-60000);
    h.snapshot.slots[3].demand=18;
    h.snapshot.slots[5].fsm=44;
    h.snapshot.slots[6].conditional='TEMPO -SN';
    h.snapshot.slots[7].demand=null;
    h.snapshot.slots[8].demand=31;
    h.config='ARR 05 · DEP 06L';
    const {items,partial}=visitChanges(old,[h],[site()],en);
    expect(partial).toBe(true);
    expect(items.map(i=>i.source)).toEqual(['ATIS 1655Z','AADC 1659Z','AADC 1659Z','TAF 1640Z']);
    expect(items.map(i=>i.text).join(' ')).toContain('1745Z · 10 → 18');
    expect(items.map(i=>i.text).join(' ')).not.toMatch(/31|null/);
    expect(visitChanges(old,[h],[site()],fr).items[1].text).toContain('Demande');
  });
  it('does not infer runway changes from manual, partial or unavailable observations',()=>{
    const h=makeHub(), old=visitSnapshot([h],now);
    h.config='DEP 06L';
    expect(visitChanges(old,[h],[],en)).toEqual({items:[],partial:true});
    h.config='ARR 05 · DEP 06L';
    h.atisStamp='ATIS MAN 1658Z';
    expect(visitChanges(old,[h],[],en)).toEqual({items:[],partial:true});
    h.available=false;
    expect(visitSnapshot([h],now)).toBeNull();
    expect(visitChanges(old,[h],[],en)).toEqual({items:[],partial:true});
  });
  it('compares only chronologically newer, complete observations and rejects invalid stored categories',()=>{
    const h=makeHub(), s=site();
    const m={ station:h.id, cat:{cat:'VFR',partial:false}, errors:[], time:'2026-12-18T16:30:00Z' };
    Object.assign(s.v,{metar:m});
    const raw=JSON.stringify(visitSnapshot([h],now-60000,[s]));
    const old=restoreVisit(raw,now);
    expect(restoreVisit(raw.replace('"cat":"VFR"','"cat":"malformed"'),now)?.categories).toEqual([]);
    expect(restoreVisit('{',now)).toBeNull();
    expect(old?.categories?.[0].cat).toBe('VFR');
    const changes=()=>visitChanges(old,[h],[s],en);
    m.cat.cat='IFR';
    expect(changes().items).toHaveLength(0);
    m.time='2026-12-18T16:55:00Z';
    expect(changes()).toEqual({items:[{id:h.id,source:'METAR 1655Z',text:'VFR → IFR'}],partial:false});
    m.cat.partial=true;
    expect(changes()).toEqual({items:[],partial:true});
  });
  it('only surfaces newly published program notices on a consistent feed',()=>{
    const h=makeHub(), old=visitSnapshot([h],now-5*60000), s=site();
    const notice = {icao:h.id, kind:'GDP', phase:'active', action:'issued',
      start:new Date(now).toISOString(),until:new Date(now+Q).toISOString(),sent:new Date(now-60000).toISOString()};
    Object.assign(s.tmi,{notices:[notice,{...notice,phase:'proposed',action:'proposed'},
      {...notice,sent:new Date(now-600000).toISOString()},{...notice,phase:'cancelled',action:'cancelled',kind:'GS'}]});
    const updates=()=>visitChanges(old,[h],[s],fr).items;
    expect(updates().map(i=>i.text)).toEqual(['GDP · 1700Z–1715Z','GS annulé']);
    s.tmi.conflict=true;
    expect(updates()).toEqual([]);
    s.tmi.conflict=false;
    s.tmi.health='stale';
    expect(updates()).toEqual([]);
    expect(visitChanges(null,[h],[s],fr).items).toHaveLength(0);
  });
});

describe('NOM prompts',()=>{
  const item: Watch={id:'CYUL',kind:'conditional',conditional:true,level:'watch',from:now,until:now+Q,
    gap:'',source:'TAF',reason:'TEMPO',peak:2};
  it('keeps confidence qualitative and directs conditional forecasts to the correct forecasters',()=>{
    expect(coordination(item,fr).map(p=>p.unit)).toEqual(['CMAC Est','ODM','NTMU']);
    expect(coordination({...item,id:'CYYC',kind:'weather'},en).map(p=>p.unit)).toEqual(['CMAC West','ODM']);
    expect(evidence(item,fr)).toBe('Conditionnel');
    expect(evidence({...item,gap:'AADC'},en)).toContain('partial data');
    expect(evidence({...item,kind:'current',conditional:false},en)).toBe('Current');
  });
  it('does not call weather a capacity deficit or prescribe a TMI',()=>{
    expect(coordination({...item,kind:'none',level:'low'},fr)).toEqual([]);
    expect(coordination({...item,kind:'none',level:'gap'},en)[0].question).toContain('missing inputs');
    expect(coordination({...item,kind:'tmi',conditional:false},en).map(p=>p.unit)).toEqual(['NTMU']);
    expect(coordination({...item,kind:'closure',conditional:false},en).map(p=>p.unit)).toEqual(['ODM']);
    expect(coordination({...item,kind:'demand',conditional:false},fr).map(p=>p.unit)).toEqual(['ODM','NTMU']);
  });
  it('ranks only the next eight intervals for the NOM on the same model as the six-hour panel',()=>{
    const h=makeHub();
    h.points[9].demand=17;
    h.points[9].hazard=true;
    h.points[9].main='IFR 1SM -SN';
    expect(nationalWatch([h],[site()],now,en)[0].level).toBe('high');
    expect(nationalWatch([h],[site()],now,en,8)[0].level).toBe('low');
    h.points[2].demand=14;
    const projected=nationalWatch([h],[site()],now,en,8)[0];
    expect(projected.kind).toBe('demand');
    expect(evidence(projected,en)).toBe('Projection');
  });
});
