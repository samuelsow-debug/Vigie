import { afterEach, describe, expect, it, vi } from 'vitest';
import { fieldRows, feet, parseFieldReport, rvrReading, trueWind, zuluInput, RVR_AGE, WIND_AGE } from '../shared/airfield';
import { airfieldObservations } from '../server/airfield';
import { handleWx } from '../server/handlers';

const now=Date.parse('2026-12-18T00:01:10Z');
const observedAt=new Date(now-120000).toISOString();
const sample=()=>({icao:'CYUL',rvr:[{runway:'06R',observedAt,ft:["6000'+",null,'<600']}],
  winds:[{station:'Field A',observedAt,from:110,reference:'M',speedKt:14,gustKt:23,runways:['06R','24L']}],
  aids:[{runway:'06R',observedAt,status:{LOC:'operational',GP:'notInUse',DME:'notApplicable'}}]});
const read=(x:unknown)=>parseFieldReport(x,'CYUL');
const ends=['06L','06R','24L','24R'];

describe('Runway sensor display',()=>{
  it('preserves bounds and missing sensors without converting absence into zero',()=>{
    expect(read(sample()).rvr[0].ft).toEqual(['>6000',null,'<600']);
    expect(feet("6,000 FT+")).toBe('>6000');
    expect(feet('M0600')).toBe('<600');
    expect(feet('')).toBeNull();
    for(const bad of [0,-5,'NaN','0800M','1 2','1FT2','?','<200+','700/1000']) expect(()=>feet(bad)).toThrow();
    expect(rvrReading('06R','<1200')?.band).toBe('belowCat2');
    expect(rvrReading('06R','>6000')?.minMod).toBe('P');
    expect(rvrReading('06R',null)).toBeNull();
  });
  it('places arrivals then departure-only ends first and never mirrors RVR or aids',()=>{
    const rows=fieldRows(read(sample()),['24L','06L'],['06L','06R'],ends,now);
    expect(rows.map(x=>x.runway)).toEqual(['24L','06L','06R','24R']);
    expect(rows[0]).toMatchObject({rvr:null,aids:null,wind:{station:'Field A'}});
    expect(rows[1]).toMatchObject({wind:null,arrival:true,departure:true});
    expect(rows[2].aids?.status).toEqual(sample().aids[0].status);
    expect(rows[3].selected).toBe(false);
    expect(fieldRows(null,[],[],ends,now).map(r=>r.runway)).toEqual(ends);
  });
  it('rejects wrong airports, impossible runways, duplicate mappings, bad gusts and undated values',()=>{
    const s=sample();
    expect(()=>read({...s,icao:'CYYZ'})).toThrow();
    expect(()=>read({...s,rvr:[{...s.rvr[0],runway:'37'}]})).toThrow();
    expect(()=>read({...s,winds:[...s.winds,...s.winds]})).toThrow();
    expect(()=>read({...s,rvr:[{...s.rvr[0],observedAt:'2026-02-30T00:00:00Z'}]})).toThrow();
    expect(()=>read({...s,winds:[{...s.winds[0],gustKt:2}]})).toThrow();
    expect(()=>read({...s,winds:[{...s.winds[0],reference:'?'}]})).toThrow();
    expect(()=>read({...s,aids:[{...s.aids[0],observedAt:''}]})).toThrow();
  });
  it('does not assume unknown navaids are operational or unused aids are unserviceable',()=>{
    const x=sample();
    x.aids[0].status.LOC='other';
    expect(read(x).aids[0].status).toEqual({LOC:'unknown',GP:'notInUse',DME:'notApplicable'});
    expect(read({...x,aids:undefined}).aids).toEqual([]);
  });
  it('expires readings independently, rejects the future and handles previous-day manual times',()=>{
    const s=sample();
    s.winds[0].observedAt=new Date(now-WIND_AGE).toISOString();
    s.aids[0].observedAt=new Date(now+61000).toISOString();
    const [row]=fieldRows(read(s),['06R'],[],ends,now);
    expect(row).toMatchObject({ wind:null,windOld:true,aids:null,aidsOld:true,rvrOld:false });
    expect(row.rvr?.observedAt).toBe(observedAt);
    expect(fieldRows(read(s),['06R'],[],ends,now+RVR_AGE)[0].rvr).toBeNull();
    expect(zuluInput('2359Z',now,WIND_AGE)).toBe('2026-12-17T23:59:00.000Z');
    expect(()=>zuluInput('0002',now,WIND_AGE)).toThrow();
    expect(()=>zuluInput('2355',now,WIND_AGE)).toThrow();
    expect(()=>zuluInput('2260',now,RVR_AGE)).toThrow();
  });
  it('preserves the direction reference, gust, calm and variable reports',()=>{
    const w=read(sample()).winds[0];
    expect(trueWind(w,-12)).toMatchObject({dir:98,speed:14,gust:23});
    expect(trueWind({...w,reference:'T'},-12)?.dir).toBe(110);
    expect(trueWind({...w,reference:'unknown'},-12)).toBeNull();
    expect(trueWind({...w,from:'VRB'},null)?.variable).toBe(true);
    expect(trueWind({...w,speedKt:0,gustKt:null},-12)?.calm).toBe(true);
  });
});
describe('Server-side feed adapter',()=>{
  afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
  it('makes no external requests without a configured and protected feed',async()=>{
    vi.stubEnv('VIGIE_PASSCODE','');vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('VIGIE_AIRFIELD_URL','https://feed.example.org/{icao}');
    const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
    expect((await airfieldObservations(['CYUL'],false)).configured).toBe(false);
    vi.stubEnv('VERCEL_ENV','preview');vi.stubEnv('VIGIE_AIRFIELD_URL','');
    expect((await airfieldObservations(['CYUL'],false)).configured).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps access behind the existing app guard',async()=>{
    vi.stubEnv('VIGIE_PASSCODE','test-only');
    const res=await handleWx(new Request('https://example.org/api/wx?what=airfield&ids=CYUL'));
    expect(res.status).toBe(401);
  });
  it('coalesces reads, isolates station failures and returns only allowlisted fields',async()=>{
    vi.stubEnv('VIGIE_PASSCODE','');vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VIGIE_AIRFIELD_URL','https://feed.example.org/{icao}');
    vi.stubEnv('VIGIE_AIRFIELD_HEADERS','{"authorization":"test-only"}');
    const fetch=vi.fn(async()=>Response.json({...sample(),hidden:'not-for-client'}));vi.stubGlobal('fetch',fetch);
    const req=new Request('https://app.example.org/api/wx?what=airfield&ids=CYUL,CYYZ,KJFK');
    const res=await handleWx(req);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const data=await res.json();
    expect(data.airports.CYUL).toEqual(read(sample()));
    expect(data.airports.CYYZ).toBeNull();
    expect(data.airports.KJFK).toBeUndefined();
    expect(JSON.stringify(data)).not.toMatch(/test-only|not-for-client|feed.example/);
    expect(fetch).toHaveBeenCalledTimes(2);
    await handleWx(req);
    // Retry only the mismatched station. A good report stays in the short-lived cache.
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(expect.objectContaining({pathname:'/CYYZ'}),expect.anything());
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({hostname:'feed.example.org'}),expect.objectContaining({redirect:'error'}));
  });
});
