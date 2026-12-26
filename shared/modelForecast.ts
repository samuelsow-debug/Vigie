// Liquid-equivalent mm/h. Hourly means for HRRR and Open-Meteo, instantaneous elsewhere.
const gridModels = ['gfs','rdps','rap','hrrr'] as const;
export type GridModel = typeof gridModels[number];
export const models = [...gridModels,'ecmwf','gdps','nbm'] as const;
export type Model = typeof models[number];
export function isHourlyFeed(m:Model): m is Exclude<Model,GridModel> {
  return m==='ecmwf' || m==='gdps' || m==='nbm';
}
export interface Sample { at: number; rate: number; types: number[]; tempC?: number; snowCm?: number | null }
export interface Forecast { model: Model; icao: string; run: number | null; retrieved?: number; samples: Sample[]; stale?: boolean }
export const hour = 3600000;
export function pivotal(model: GridModel, run: number, at: number) {
  const rh = new Date(run).toISOString().replace(/\D/g,'').slice(0,10);
  const p = { gfs:'prateptype_cat-met', rdps:'prateptype-imp', rap:'ref1km_ptype', hrrr:'ref1km_ptype' }[model];
  return 'https://www.pivotalweather.com/model.php?' + new URLSearchParams({
    m:model, rh, fh:String((at-run)/hour), p, r:model==='gfs'?'na':'conus',
  });
}

// WMO GRIB2 table 4.201 for RDPS. NOAA fields are separate flags and can overlap.
export function readPoint(csv: string, model: GridModel, run: number, lat: number, lon: number, typesCsv?: string, temperatureCsv?: string): Sample[] {
  const temperatures = new Map<string,number>();
  if (temperatureCsv) {
    const [header,...rows] = temperatureCsv.trim().split(/\r?\n/);
    if (header.endsWith('Temperature_height_above_ground[unit="K"]')) {
      for (const row of rows) {
        const cells = row.split(',');
        const c = Number(cells[4])-273.15;
        if (c>=-90 && c<=60) temperatures.set(cells.slice(0,4).join(','),Math.round(c*10)/10);
      }
    }
  }
  const byTime = new Map<string,string>();
  // NCSS labels the 1-hour interval at its midpoint. Match the flags at
  // the ending instant on the same grid cell, even across midnight.
  const hourly = model==='hrrr';
  const amounts = new Map<string,number>();
  if (hourly) {
    const [header,...rows] = csv.trim().split(/\r?\n/);
    if (!header.endsWith('Total_precipitation_surface_1_Hour_Accumulation[unit="kg.m-2"]') || !typesCsv)
      throw Error('Invalid HRRR accumulation');
    for (const row of rows) {
      const cells = row.split(',');
      const end = Date.parse(cells[0])+hour/2;
      if (cells[4]?.trim()) amounts.set([end,...cells.slice(1,4)].join(','),Number(cells[4]));
    }
    csv = typesCsv;
  } else if (typesCsv) {
    const [header,...rows] = typesCsv.trim().split(/\r?\n/);
    if (!header.includes('Precipitation_type_surface') || !header.includes('4.201')) throw Error('Invalid type table');
    for (const row of rows) {
      const cells = row.split(',');
      byTime.set(cells.slice(0,4).join(','),cells[4]);
    }
  }
  const [head, ...lines] = csv.trim().split(/\r?\n/);
  const keys = head.split(',').map(s => s.split('[')[0].toLowerCase());
  if (!hourly && !/precipitation_rate_surface\[unit="kg.m-2.s-1"\]/i.test(head)) throw Error('Unknown precipitation units');
  const flags = ['rain','freezing_rain','snow','ice_pellets'];
  const result = new Map<number, Sample>();
  for (const line of lines) {
    const cells = line.split(',');
    const value = (key: string) => {
      const cell = cells[keys.indexOf(key)]?.trim();
      return cell ? Number(cell) : NaN;
    };
    const at = Date.parse(cells[keys.indexOf('time')]);
    if (!Number.isFinite(at) || at < run || (at-run)%hour !== 0 || at > run+186*hour) continue;
    const dy = value('latitude')-lat, dx = (value('longitude')-lon+540)%360-180;
    if (!(Math.hypot(dy,dx*Math.cos(lat*Math.PI/180)) < (hourly?0.04:0.45))) continue;
    const rate = hourly ? amounts.get([at,...cells.slice(1,4)].join(',')) ?? NaN
      : value('precipitation_rate_surface')*3600;
    if (!Number.isFinite(rate) || rate < 0 || rate > 1000) continue;
    const kind = Number(byTime.get(cells.slice(0,4).join(',')));
    const types = model==='rdps' ? (Number.isInteger(kind) && kind>0 && kind<15 ? [kind] : [])
      : [1,3,5,8].filter((_,i) => value('categorical_'+flags[i]+'_surface')===1);
    const tempC = temperatures.get(cells.slice(0,4).join(','));
    result.set(at,{at,rate,types,tempC});
  }
  return [...result.values()].sort((a,b)=>a.at-b.at);
}

export const refreshMs = 15 * 60_000;
export const maxAgeMs = 2 * hour;
export type ForecastIssue = 'timeout' | 'limited' | 'unavailable' | 'incomplete' | 'network' | 'auth';
export type ForecastSnapshot = Forecast & { fetchedAt: number; issue?: ForecastIssue };

export function usableForecast(d: ForecastSnapshot | undefined, icao: string, model: Model, now: number) {
  return d && d.icao === icao && d.model === model &&
    Number.isFinite(isHourlyFeed(model) ? d.retrieved : d.run) &&
    Number.isFinite(d.fetchedAt) && d.fetchedAt <= now + 60_000 && now - d.fetchedAt < maxAgeMs &&
    Array.isArray(d.samples) && d.samples.some(s => s.at >= now && s.at < now + 168 * hour) &&
    d.samples.every(s => Number.isFinite(s.at) && Number.isFinite(s.rate) && Array.isArray(s.types));
}
