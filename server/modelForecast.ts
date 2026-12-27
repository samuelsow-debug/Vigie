import { paths, prefixes, root } from '../shared/forecastOverlay';
import { hourlyForecast } from './hourlyForecast';
import { getAirport } from '../src/airports';
import { hour, isHourlyFeed, models, type GridModel, readPoint, type Model, type Forecast } from '../shared/modelForecast';
import { cached, fetchUpstream, json, wrap } from './http';

export function cycles(model: GridModel, xml: string, now: number) {
  const re = new RegExp('/'+prefixes[model]+'_(\\d{4})(\\d{2})(\\d{2})_(\\d{2})00\\.grib2"', 'g');
  const dates = new Map<number,string>();
  for (const m of xml.matchAll(re)) {
    const run = Date.parse(m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':00Z');
    if (run<=now && now-run < (model==='rap'||model==='hrrr'?8:24)*hour) dates.set(run,m[0].slice(1,-1));
  }
  return [...dates].sort(([a],[b])=>b-a);
}

function hrrrGrid(icao:string,lat:number,lon:number) {
  return cached('hrrr-grid:'+icao,10*60000,()=>gridForecast('hrrr',icao,lat,lon),{staleMaxMs:0});
}

async function forecast(model: Model, icao: string, lat: number, lon: number): Promise<Forecast> {
  if (isHourlyFeed(model)) return hourlyForecast(model,icao,lat,lon);
  const grid = model==='hrrr' ? hrrrGrid(icao,lat,lon).then(r=>r.value) : gridForecast(model,icao,lat,lon);
  if (model==='rap') return grid; // No equivalent hourly feed.

  // Give the run-specific grid a head start. A slow grid can still win
  // if the hourly service is unavailable. Never mix sources or models.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const delay = new Promise<null>(resolve => { timer=setTimeout(()=>resolve(null),10000); });
  const early = await Promise.race([grid.catch(()=>null),delay]);
  clearTimeout(timer);
  if (early) return early;
  return Promise.any([grid,hourlyForecast(model,icao,lat,lon)]);
}

async function gridForecast(model: GridModel, icao: string, lat: number, lon: number): Promise<Forecast> {
  const path = '/grib/'+paths[model];
  const catalog = await cached('catalog:'+model, 600000, async () => {
    const r = await fetchUpstream(root+'/catalog'+path+'/catalog.xml',{timeoutMs:8000});
    if (!cycles(model,r.text,Date.now()).length) throw Error('No recent cycle');
    return r.text;
  });
  const now = Date.now();
  for (const [run,file] of cycles(model,catalog.value,now).slice(0,2)) {
    const base = root+'/ncss/grid'+path+'/'+file+'?var=';
    const point = '&latitude='+lat.toFixed(3)+'&longitude='+lon.toFixed(3);
    const read = async (vars:string) => (await fetchUpstream(base+vars+point+'&time=all&accept=csv',
      {timeoutMs:model==='rdps'?38000:18000,accept:'text/csv'})).text;
    try {
      const temperature = read('Temperature_height_above_ground&vertCoord=2').catch(()=>undefined);
      const [csv,types] = model==='rdps'
        ? await Promise.all([read('Precipitation_rate_surface'),read('Precipitation_type_surface')])
        : model==='hrrr'
        ? await Promise.all([read('Total_precipitation_surface_1_Hour_Accumulation'),
            read('Categorical_freezing_rain_surface,Categorical_ice_pellets_surface,Categorical_rain_surface,Categorical_snow_surface')])
        : [await read('Categorical_Freezing_Rain_surface,Categorical_Ice_Pellets_surface,Categorical_Rain_surface,Categorical_Snow_surface,Precipitation_rate_surface')];
      const samples = readPoint(csv,model,run,lat,lon,types,await temperature);
      if (samples.filter(s=>s.at>=now).length>=3) return {model,icao,run,samples};
    } catch { /* The latest file can still be under construction. Never merge cycles. */ }
  }
  throw Error('No usable model cycle');
}

export const handleModel = wrap(async (_req,url) => {
  const model = url.searchParams.get('model') as Model;
  const ap = getAirport(url.searchParams.get('icao') ?? '');
  if (!ap || !models.includes(model)) return json({error:'Invalid model or airport'},{status:400});
  try {
    // An explicit high-resolution map needs a run ID even if the fast
    // point forecast returned an hourly backup during a slow grid download.
    const regional = model==='hrrr' && url.searchParams.get('grid')==='1';
    const result = regional ? await hrrrGrid(ap.icao,ap.lat,ap.lon)
      : await cached('forecast:v3:'+model+':'+ap.icao, 15*60000,
        () => forecast(model,ap.icao,ap.lat,ap.lon), { staleMaxMs: 2*hour });
    return json({...result.value,stale:result.stale},{sMaxAge:result.stale?60:600,swr:0});
  } catch { return json({error:'Forecast unavailable'},{status:503}); }
});
