import { afterEach, expect, it, vi } from 'vitest';
import { handleModel } from '../server/modelForecast';
import { hourlyForecast, parseHourly } from '../server/hourlyForecast';
import { accumulation, snowfall, winterImpacts } from '../shared/snow';
import { hour } from '../shared/modelForecast';

const data = {
  latitude:45.3, longitude:-75.7, utc_offset_seconds:0,
  hourly_units:{time:'iso8601',temperature_2m:'°C',snowfall:'cm',precipitation:'mm',weather_code:'wmo code'},
  hourly:{time:[1,2,3].map(h=>'2026-12-26T0'+h+':00'),temperature_2m:[-4,-3,-3],
    snowfall:[0.68,0.68,1.22],precipitation:[0,0,0.4],weather_code:[73,73,75]},
};
const start=Date.parse('2026-12-26T00:00Z');
const parse=(input:unknown)=>parseHourly(JSON.stringify(input),45.32,-75.67);
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();vi.useRealTimers()});
it('preserves NBM hourly snow independently of rounded liquid amounts',()=>{
  const samples=parse(data);
  expect(samples[0].at).toBe(start+hour);
  expect(snowfall(samples[0])?.cm).toBe(0.68);
  expect(winterImpacts(samples.slice(0,1)).snow).toBe(true);
  expect(accumulation(samples,'nbm',start,3)).toBeCloseTo(2.58);
});
it('rejects incorrect units, grids, shifted time and incomplete snow totals',()=>{
  for(const change of [{longitude:-71},{utc_offset_seconds:3600},{hourly_units:{}}])
    expect(()=>parse({...data,...change})).toThrow();
  const samples=parse({...data,hourly:{...data.hourly,snowfall:[1,null,1]}});
  expect(accumulation(samples,'gdps',start,3)).toBeNull();
});
it.each([['ecmwf','ecmwf_ifs025'],['gdps','gem_global'],['nbm','ncep_nbm_conus']] as const)('requests only %s without inventing a run',async(model,source)=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(start);
  vi.stubEnv('VIGIE_OPEN_METEO_KEY','');
  const fetcher=vi.fn(async(url:string)=>new Response(JSON.stringify(data)));
  vi.stubGlobal('fetch',fetcher);
  const result=await hourlyForecast(model,'CYOW',45.32,-75.67);
  expect(new URL(fetcher.mock.calls[0][0]).searchParams.get('models')).toBe(source);
  expect(new URL(fetcher.mock.calls[0][0]).searchParams.get('forecast_days')).toBe('16');
  expect(result).toMatchObject({model,run:null,retrieved:start});
});

it.each([['gfs','gfs_global'],['rdps','gem_regional'],['hrrr','gfs_hrrr']] as const)(
  'keeps %s and sums hourly snow when the grid is down',async(model,source)=>{
    vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(start);
    vi.stubEnv('VIGIE_PASSCODE','');
    const fetcher=vi.fn(async(url:string)=>{
      if(url.includes('thredds')) throw Error('catalog unavailable');
      expect(new URL(url).searchParams.get('models')).toBe(source);
      return new Response(JSON.stringify(data));
    });
    vi.stubGlobal('fetch',fetcher);
    const r=await handleModel(new Request('https://example.org/api/wx?what=model&icao=CYOW&model='+model));
    expect(r.status).toBe(200);
    const result=await r.json();
    expect(result).toMatchObject({model,icao:'CYOW',run:null,retrieved:start,stale:false});
    expect(accumulation(result.samples,model,start,3)).toBeCloseTo(2.58);
    expect(fetcher).toHaveBeenCalledTimes(2);
  }
);

it('uses the same-model backup after ten seconds of a slow GFS catalog',async()=>{
  vi.useFakeTimers();vi.setSystemTime(start);
  vi.stubEnv('VIGIE_PASSCODE','');
  const fetcher=vi.fn(async(url:string)=>{
    if(url.includes('thredds')) {
      await new Promise(resolve=>setTimeout(resolve,15000));
      throw Error('timeout');
    }
    return new Response(JSON.stringify({...data,latitude:44.88,longitude:-63.51}));
  });
  vi.stubGlobal('fetch',fetcher);
  const response=handleModel(new Request('https://example.org/api/wx?what=model&icao=CYHZ&model=gfs'));
  await vi.advanceTimersByTimeAsync(9999);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await (await response).json()).toMatchObject({icao:'CYHZ',model:'gfs',run:null,retrieved:start+10000});
  await vi.advanceTimersByTimeAsync(5000);
});
