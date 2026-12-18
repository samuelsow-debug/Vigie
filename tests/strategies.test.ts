import {describe,expect,it} from 'vitest';
import {parseAadc} from '../shared/aadc';
import {traffic, type Summary} from '../src/overview';
import {analyse,blankStudy,hubData,type Study} from '../src/shift/impact';
import {Q} from '../src/shift/impactCapacity';
import {compareStrategies, defaults, type Assumptions} from '../src/shift/strategies';

const now=Date.parse('2026-12-18T21:05:00Z');
const start=Date.parse('2026-12-18T22:00:00Z');
const asIso=(ms:number)=>new Date(ms).toISOString();
const hm=(ms:number)=>asIso(ms).slice(11,16).replace(':','');
// A = airborne, G = ground, U = US origin, C = prior CTA. Use the actual FAA parser.
function fixture(bins=['GGG','GG'],rate=8, quarters=20) {
  const data=parseAadc({
    name:'CYYZ',dateTime:'182105',rates:Array(8).fill(String(rate)),
    timeBuckets:Array.from({length:quarters},(_,i)=>{
      const at=start+i*Q, day=asIso(at).slice(8,10), list=Array.from(bins[i]??'');
      return {
        day,time:hm(at),
        counts:list.map(c=>({type:'STATUS',name:c==='A'?'Flight Active':c==='C'?'EDCT Issued':'Departing',count:1})),
        flights:list.map((c,j)=>({
          acid:'ABC'+(100+i*20+j),origin:c==='U'?'KJFK':'CYUL',departureCenter:c==='U'?'ZNY':'CZU',
          etd:c==='A'?'A18/2055':'P18/2130',eta:(c==='C'?'C':'E')+day+'/'+hm(at+j*60_000),
        })),
      };
    }),
  },new Date(now));
  const row={v:{icao:'CYYZ'},old:[],missing:['TAF','ATIS','METAR'],includeDemand:true,
    d:traffic({ok:true,covered:true,fetchedAt:asIso(now),data},{},now,false)} as unknown as Summary;
  const h=hubData('CYYZ',row,data,{},undefined,now);
  const run=(settings:Partial<Assumptions>={},study:Partial<Study>={})=>compareStrategies(
    h,analyse(h,{...blankStudy(),from:start,...study}),data,now,{...defaults,...settings});
  return {data,h,run};
}

describe('TMI comparison with the same forecast and AADC arrivals',()=>{
  it('shows when shifting a single departure increases the maximum delay while leaving total minutes unchanged',()=>{
    const {run,data}=fixture();
    const original=JSON.stringify(data);
    const r=run();
    expect(r.total).toBe(5);
    expect(r.eligible).toBe(5);
    expect(r.through).toBe(start+20*Q);
    expect(r.rows).toEqual([
      {option:'base',delayed:2,ground:0,avg:6,max:15,groundMinutes:0,residualMinutes:30,remaining:0,clearAt:start+3*Q},
      {option:'apreq',delayed:1,ground:1,avg:6,max:30,groundMinutes:30,residualMinutes:0,remaining:0,clearAt:start+3*Q},
      {option:'gdp',delayed:2,ground:2,avg:6,max:15,groundMinutes:30,residualMinutes:0,remaining:0,clearAt:start+3*Q},
    ]);
    expect(JSON.stringify(data)).toBe(original);
  });
  it('protects active and already controlled flights in every option',()=>{
    const r=fixture(['AGC','AA']).run();
    expect(r.eligible).toBe(1);
    expect(r.rows[0]).toMatchObject({ground:0,delayed:2,max:15});
    expect(r.rows[1]).toMatchObject({ground:1,delayed:1,max:30});
    expect(r.rows[2]).toMatchObject({ground:1,delayed:1,max:30});
  });
  it('applies the lead time and the same centre scope to either type of ground action',()=>{
    const {run}=fixture(['GUU','AA']);
    expect(run().eligible).toBe(3);
    expect(run({scope:'CA'}).eligible).toBe(1);
    expect(run({scope:'ZNY'}).eligible).toBe(2);
    expect(run({lead:30}).eligible).toBe(0);
    expect(run({scope:'CZV'}).rows.every(r=>r.ground===0)).toBe(true);
    expect(run({limit:15}).rows[1]).toMatchObject({ground:0,residualMinutes:30});
    expect(run({limit:15}).rows[2]).toMatchObject({ground:1,groundMinutes:30});
    expect(run({limit:7}).reason).toBe('assumptions');
  });
  it('does not assign a hold for an uncertain status, missing ETD or a departure already due',()=>{
    const {data,run}=fixture();
    data.buckets[0].flights[1].etdIso=null;
    data.buckets[0].flights[2].etdIso=asIso(now-1000);
    expect(run().eligible).toBe(3);
    data.buckets[1].flights[0].etd='A18/2100';
    expect(run()).toMatchObject({protectedBins:1,eligible:1});
  });
  it('follows the selected rate including explicit AAR0 and never backfills CPT gaps with FSM',()=>{
    const {run}=fixture(['GG']);
    expect(run().rows.every(r=>r.max===0&&r.clearAt===null)).toBe(true);
    expect(run({},{raw:'0',duration:1}).rows.every(r=>r.max===15 && r.clearAt===start+2*Q)).toBe(true);
    expect(run({},{choice:'cpt'})).toMatchObject({reason:'incomplete',rows:[]});
    expect(run({},{raw:'bad'}).rows).toEqual([]);
    expect(run().rows.every(r=>r.max===0)).toBe(true);
  });
  it('carries fractional slots only',()=>{
    const {run}=fixture(['GG','G','GG'],6);
    expect(run().rows[0]).toMatchObject({delayed:2,max:15,clearAt:start+4*Q});
    const light=fixture(['','GGG']).run();
    expect(light.rows[0]).toMatchObject({delayed:1,max:15});
  });
  it('uses only verified spare capacity after midnight and honours the following bank',()=>{
    const bins=['','','','','','','','GGG','GG','G'];
    expect(fixture(bins).run().rows[0]).toMatchObject({delayed:1,max:30,clearAt:start+10*Q});
    const missing=fixture(bins,8,9).run();
    expect(missing.through).toBe(start+9*Q);
    expect(missing.rows.every(r=>r.remaining===1 && r.avg==null && r.max==null && r.clearAt==null)).toBe(true);
  });
  it('treats full closures and no flights separately',()=>{
    const closed=fixture(['GGG'],0).run();
    expect(closed.rows.every(r=>r.remaining===3&&r.avg==null&&r.max==null)).toBe(true);
    const empty=fixture([]).run();
    expect(empty.total).toBe(0);
    expect(empty.rows.every(r=>r.remaining===0&&r.avg==null&&r.max==null)).toBe(true);
  });
  it('ends at six hours even when a later recovery rate is available',()=>{
    const {run}=fixture(['GGG'],8,40);
    expect(run().through).toBe(start+24*Q);
  });
  it('requires matching flight coverage and rejects duplicate identities rather than counting twice',()=>{
    const {run,data}=fixture();
    const f=data.buckets[1].flights[0];
    f.acid=data.buckets[0].flights[0].acid;
    expect(run()).toMatchObject({reason:'duplicate',rows:[]});
    f.acid='ZZZ1';
    f.etaIso=asIso(start);
    expect(run()).toMatchObject({reason:'flights',rows:[]});
    data.buckets[1].flights=[];
    expect(run()).toMatchObject({reason:'flights',total:5,rows:[]});
  });
  it('skips outdated, mismatched or incomplete sources',()=>{
    const {run,data}=fixture();
    data.buckets[0].status.arrived=1;
    expect(run().reason).toBe('status');
    data.updated=asIso(now-11*60_000);
    expect(run().reason).toBe('stale');
    data.icao='CYUL';
    expect(run().reason).toBe('source');
    expect(fixture(['GGG'],8,7).run().reason).toBe('incomplete');
  });
  it('preserves the same total waiting minutes when changing only the sequence of arrivals',()=>{
    for (let j=0;j<40;j++) {
      const bins=Array.from({length:8},(_,i)=>'GAUGGA'.slice(0,(j*j+9*i+j*i)%7));
      const {total,rows}=fixture(bins,12).run();
      for (const row of rows) {
        expect(row.remaining).toBe(0);
        expect(row.ground).toBeLessThanOrEqual(row.delayed);
        expect(row.delayed).toBeLessThanOrEqual(total!);
        expect(row.groundMinutes+row.residualMinutes).toBe(rows[0].residualMinutes);
      }
    }
  });
});
