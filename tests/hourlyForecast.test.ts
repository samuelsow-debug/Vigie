import { afterEach, expect, it, vi } from 'vitest';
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
