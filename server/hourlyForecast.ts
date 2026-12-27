import { env, fetchUpstream } from './http';
import { hour, type Forecast, type Sample } from '../shared/modelForecast';

const sources = {gfs:'gfs_global',rdps:'gem_regional',hrrr:'gfs_hrrr',ecmwf:'ecmwf_ifs025', gdps:'gem_global', nbm:'ncep_nbm_conus'};

// Convert Open-Meteo WMO interpretation codes to Vigie's precipitation classes.
function classes(code:number|null, snow:number|null) {
  const types:number[] = [];
  if (code!=null) {
    if ([51,53,55].includes(code)) types.push(11);
    if ([56,57].includes(code)) types.push(12);
    if ([61,63,65,80,81,82].includes(code)) types.push(1);
    if ([66,67].includes(code)) types.push(3);
    if ([95,96,99].includes(code)) types.push(2);
    if ([96,99].includes(code)) types.push(13);
  }
  if (snow || [71,73,75,77,85,86].includes(code??0)) types.push(5);
  return types;
}

export function parseHourly(text:string,lat:number,lon:number) {
  const {hourly:h,hourly_units:u,latitude,longitude,utc_offset_seconds:offset} = JSON.parse(text);
  if (!h || offset!==0 || u?.time!=='iso8601' || u.precipitation!=='mm' || u.snowfall!=='cm'
    || u.temperature_2m!=='°C' || u.weather_code!=='wmo code' || !Array.isArray(h.time)
    || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.hypot(latitude-lat,longitude-lon)>0.4)
    throw Error('Unexpected forecast grid or units');
  const samples:Sample[]=[];
  for (const [i,time] of h.time.entries()) {
    const at = Date.parse(time+'Z');
    const rate=h.precipitation[i], snow=h.snowfall[i], temp=h.temperature_2m[i];
    if (!Number.isFinite(at) || at%hour || at<=(samples.at(-1)?.at??0)
      || !Number.isFinite(rate) || rate<0 || rate>1000) continue;
    const snowCm=Number.isFinite(snow) && snow>=0 && snow<=100 ? snow : null;
    const types=classes(h.weather_code[i],snowCm);
    samples.push({at,rate,types,snowCm,tempC:Number.isFinite(temp)&&temp>=-90&&temp<=60?temp:undefined});
  }
  return samples;
}

export async function hourlyForecast(model:keyof typeof sources,icao:string,lat:number,lon:number):Promise<Forecast> {
  const key=env('VIGIE_OPEN_METEO_KEY')?.trim();
  const url=new URL('https://'+(key?'customer-api':'api')+'.open-meteo.com/v1/forecast');
  url.search=new URLSearchParams({latitude:String(lat),longitude:String(lon),models:sources[model],
    hourly:'temperature_2m,precipitation,snowfall,weather_code',forecast_days:'16'}).toString();
  if (key) url.searchParams.set('apikey',key);
  const response=await fetchUpstream(url.href,{timeoutMs:12000,accept:'application/json'});
  const samples=parseHourly(response.text,lat,lon);
  const retrieved=Date.now();
  if (samples.filter(s=>s.at>=retrieved && s.at<retrieved+24*hour).length<3) throw Error('No current forecast');
  return {model,icao,run:null,retrieved,samples};
}
