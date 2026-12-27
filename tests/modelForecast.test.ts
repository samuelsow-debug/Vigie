import { afterEach, expect, it, vi } from 'vitest';
import { hour, pivotal, readPoint } from '../shared/modelForecast';
import { cycles } from '../server/modelForecast';
import { GET } from '../server/entries/wx';

const run = Date.parse('2026-12-26T00:00Z');
const catalog = '<catalogRef urlPath="grib/NCEP/GFS/Global_0p25deg/GFS_Global_0p25deg_20261226_0000.grib2"/>';
const fields = 'time,station,latitude[unit="degrees_north"],longitude[unit="degrees_east"],';
const rate = 'Precipitation_rate_surface[unit="kg.m-2.s-1"]';
const first = (h:number) => new Date(run+h*hour).toISOString()+',YUL,45.5,-73.75,';
const csv = fields+rate+',Categorical_Snow_surface,Categorical_Freezing_Rain_surface\n'+
  [6,9,12,15].map(h=>first(h)+'0.0005,1,1').join('\n');

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.unstubAllEnvs()});
it('selects recent cycles for the requested model without accepting future runs',()=>{
  expect(cycles('gfs',catalog,run+hour)[0][0]).toBe(run);
  expect(cycles('gfs',catalog,run-1)).toEqual([]);
  expect(cycles('gfs',catalog,run+25*hour)).toEqual([]);
  expect(cycles('rap',catalog,run+hour)).toEqual([]);
});
it('converts the instantaneous rate, preserving mixed flags even in reordered columns',()=>{
  const data=readPoint(csv,'gfs',run,45.47,-73.74);
  expect(data[0]).toEqual({at:run+6*hour,rate:1.8,types:[3,5]});
  expect(readPoint(csv,'rap',run,49,-123)).toEqual([]);
  expect(readPoint(csv.replaceAll('0.0005','NaN'),'gfs',run,45.47,-73.74)).toEqual([]);
  expect(()=>readPoint(csv.replace('kg.m-2.s-1','mm'),'gfs',run,45.47,-73.74)).toThrow();
});
it('joins RDPS types by time and location, avoiding one-hour offsets',()=>{
  const types=fields+'Precipitation_type_surface[unit="(Code table 4.201)"]\n'+first(0)+'6\n'+first(1)+'3';
  const data=readPoint(fields+rate+'\n'+first(1)+'0.001\n'+first(2)+'0.0001','rdps',run,45.47,-73.74,types);
  expect(data.map(s=>s.types)).toEqual([[3],[]]);
});
it('opens the matching cycle and forecast hour across a year boundary',()=>{
  const u=new URL(pivotal('gfs',run,run+168*hour));
  expect(u.hostname).toBe('www.pivotalweather.com');
  expect(Object.fromEntries(u.searchParams)).toMatchObject({m:'gfs',rh:'2026122600',fh:'168',r:'na'});
});
it('only requests a known model and airport, and caches repeated consultations',async()=>{
  vi.stubEnv('VIGIE_PASSCODE','');
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(run+hour);
  const fetcher=vi.fn(async (url:string)=>new Response(url.includes('catalog.xml')?catalog:csv));
  vi.stubGlobal('fetch',fetcher);
  const get=(icao:string,model:string)=>GET(new Request('https://example.org/api/wx?what=model&model='+model+'&icao='+icao));
  expect((await get('XXXX','gfs')).status).toBe(400);
  expect((await get('CYUL','bad')).status).toBe(400);
  expect(fetcher).not.toHaveBeenCalled();
  const r=await get('CYUL','gfs');
  expect(await r.json()).toMatchObject({icao:'CYUL',run,model:'gfs',stale:false});
  await get('CYUL','gfs');
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it('matches HRRR hourly amounts to flags at interval end across midnight',()=>{
  const totals = fields+'Total_precipitation_surface_1_Hour_Accumulation[unit="kg.m-2"]\n'+first(23.5)+'1.25';
  const flags = fields+'Categorical_snow_surface\n'+first(23)+'0\n'+first(24)+'1';
  expect(readPoint(totals,'hrrr',run,45.5,-73.75,flags)).toEqual([{at:run+24*hour,rate:1.25,types:[5]}]);
  expect(readPoint(totals,'hrrr',run,45.5,-73.75,flags.replaceAll('45.5','45.51'))).toEqual([]);
  expect(()=>readPoint(csv,'hrrr',run,45.5,-73.75,flags)).toThrow();
  expect(cycles('hrrr','/HRRR_CONUS_2p5km_20261226_0000.grib2"',run+hour)[0][0]).toBe(run);
  expect(new URL(pivotal('hrrr',run,run+24*hour)).searchParams.get('fh')).toBe('24');
});

it('keeps GFS through hour 384 without filling gaps or exceeding the cycle horizon',()=>{
  const tail = fields+rate+'\n'+[189,381,384,387].map(h=>first(h)+'0.0001').join('\n');
  expect(readPoint(tail,'gfs',run,45.47,-73.74).map(s=>(s.at-run)/hour)).toEqual([189,381,384]);
});
