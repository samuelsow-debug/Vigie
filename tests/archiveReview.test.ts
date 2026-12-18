import { describe,expect,it } from 'vitest';
import { quarter as q, type Capture, type CaptureRow } from '../shared/archive';
import { archiveSeries, reviewArchive, suggestedPoint } from '../src/shift/archiveReview';

const from = Date.parse('2026-12-18T17:00:00Z');
const before = from - 300_000;
const now = from+9*q;
const taf = 'TAF CYUL 181630Z 1817/1917 09010KT P6SM SCT030 TEMPO 1817/1818 2SM -SN OVC005 FM181800 14012KT 5SM BR BKN012';
function capture(at:number, extras:Partial<CaptureRow>={}):Capture {
  const row:CaptureRow = {
    id:'CYUL', taf, metar:'', atisAt:at, config:'ARR 06L · DEP 06R', updated:at,
    slots:Array.from({length:8},(_,i)=>({
      at:from+i*q, demand:10, fsm:40, arrived:null,
    })), ...extras,
  };
  return {at,source:'server',rows:[row]};
}
function complete() {
  const p = capture(now);
  for (const s of p.rows[0].slots) s.arrived=s.demand=9;
  return p;
}
function review(...points:Capture[]) {
  const history=archiveSeries(points,'CYUL',now);
  return reviewArchive(history,history.at(-1)!);
}

describe('operational archive review',()=>{
  it('filters by airport, rejects future and duplicate captures and defaults to a completed horizon',()=>{
    const base=capture(before);
    const a=archiveSeries([base,capture(now),capture(now+q),capture(from+q),base,capture(from,{id:'CYVR'})],'CYUL',now);
    expect(a.map(x=>x.at)).toEqual([now,from+q,before]);
    expect(suggestedPoint(a,now)?.at).toBe(from+q);
    expect(suggestedPoint([],now)).toBeUndefined();
  });

  it('aligns to full quarters and sums only verified arrivals',()=>{
    const result=review(capture(before),complete());
    expect(result).toMatchObject({from,until:from+8*q,demand:80,arrived:72,delta:-8,covered:8});
    expect(result.slots[0]).toMatchObject({fsm:40,revised:null,arrived:9,reported:now});
    const allZero=complete();
    allZero.rows[0].slots.forEach(s=>s.demand=s.arrived=0);
    expect(review(capture(before),allZero).arrived).toBe(0);
  });

  it('keeps missing estimates and unconfirmed, premature, or duplicated arrivals unknown',()=>{
    const early=complete();
    early.rows[0].updated=from+7*q;
    early.rows[0].slots[4].arrived=7;
    early.rows[0].slots.push({...early.rows[0].slots[3]});
    const base=capture(before);
    base.rows[0].slots.shift();
    const result=review(base,early);
    expect(result).toMatchObject({demand:null,arrived:null,delta:null,covered:5});
    expect(result.slots[0]).toMatchObject({demand:null,arrived:9});
    expect(result.slots[3].arrived).toBeNull();
    expect(result.slots[4].arrived).toBeNull();
    expect(result.slots[7].arrived).toBeNull();
  });

  it('uses exact UTC slots, drops incomplete revisions and does not use retrospective AARs',()=>{
    const first=complete(),last=complete(),middle=capture(from+2*q);
    first.at=first.rows[0].updated=from+8*q;
    last.rows[0].slots[0].arrived=null;
    last.rows[0].slots[1].at-=86400000;
    middle.rows[0].slots.forEach(s=>s.fsm=32);
    const result=review(first,capture(before),middle,last);
    expect(result.arrived).toBeNull();
    expect(result.slots[0]).toMatchObject({arrived:null,revised:null});
    expect(result.slots[1]).toMatchObject({arrived:9,reported:first.at,revised:null});
    expect(result.slots[2]).toMatchObject({revised:32,revisedAt:middle.at});
    expect(result.slots[7].revised).toBe(32);
  });

  it('takes ATIS from within the horizon, including a switch back',()=>{
    const changed=capture(from+q,{config:'ARR 24L · DEP 24R'});
    const old=capture(from+2*q,{config:'ARR 24L · DEP 24R',atisAt:before-60_000});
    const result=review(capture(before),changed,old,capture(from+3*q),capture(now,{config:'ARR 09'}));
    expect(result.configs.map(c=>c.config)).toEqual(['ARR 06L · DEP 06R','ARR 24L · DEP 24R','ARR 06L · DEP 06R']);
  });

  it('uses the original TAF at observation time, preserves TEMPO and excludes other airports and repeated reports',()=>{
    const metar='SPECI CYUL 181730Z 11010KT 2SM -SN OVC006 M02/M04 A2992';
    const result=review(capture(before),capture(from+3*q,{metar}),capture(from+4*q,{metar}),
      capture(from+5*q,{metar:'METAR CYUL 181800Z 14012KT 5SM BR BKN012 M01/M03 A2993',taf:''}),
      capture(from+6*q,{metar:metar.replace('CYUL','CYYZ').replace('1730','1820')}),
      capture(now,{metar:metar.replace('1730','1900')}));
    expect(result.wx.reports).toMatchObject([
      {at:from+2*q,report:'SPECI',forecast:'VFR',observed:'IFR',overlays:['TEMPO IFR']},
      {at:from+4*q,report:'METAR',forecast:'MVFR',observed:'MVFR',overlays:[]},
    ]);
  });

  it('rejects an invalid TAF or one issued after the snapshot and skips incomplete categories',()=>{
    const metar='METAR CYUL 181800Z 12010KT 10SM 00/M01 A3000';
    for(const raw of ['TAF CYUL 999999Z 9999/9999', taf.replace('1630','1715'),taf.replace('CYUL','CYYZ')]){
      const result=review(capture(before,{taf:raw}),capture(from+5*q,{metar}));
      expect(result.wx.issued).toBeNull();
      expect(result.wx.reports[0]).toMatchObject({observed:null,forecast:null});
    }
  });
});
