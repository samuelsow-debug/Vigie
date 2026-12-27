import { hour, isHourlyFeed, type Model, type Sample } from './modelForecast';

// Screening assumptions for fresh snow. Mixed precipitation has no known snow fraction.
export function snowfall(s: Sample) {
  if (s.snowCm!==undefined) return s.snowCm===null ? null : {cm:s.snowCm,ratio:0};
  if (!s.rate) return { cm:0, ratio:0 };
  if (s.types.length!==1) return null;
  const type = s.types[0];
  if ([1,3,8,11,12].includes(type)) return { cm:0, ratio:0 };
  if (type!==5 && type!==6) return null;
  const t = s.tempC;
  const ratio = type===6 ? 5 : t==null ? 10 : t>=0 ? 5 : t<=-10 ? 15 : 10;
  return { cm:s.rate*ratio/10, ratio };
}

export function snowBand(cm:number) {
  return cm>=2 ? 'high' : cm>=1 ? 'medium' : 'low';
}

// Integrate linearly between instantaneous samples. Each hourly mean already covers the
// preceding hour. Reject partial windows, gaps and indeterminate snow fractions.
export function accumulation(samples:Sample[], model:Model, start:number, hours:number) {
  // Open-Meteo samples always carry snowCm (null when missing), including
  // hourly backups for models whose primary grid has instantaneous rates.
  const hourly = model==='hrrr' || isHourlyFeed(model) || samples[0]?.snowCm!==undefined;
  const step = model==='gfs' && !hourly ? 3 : 1;
  let total = 0;
  const byTime = new Map(samples.map(s=>[s.at,s]));
  for (let h=step; h<=hours; h+=step) {
    const end = start+h*hour;
    const b = byTime.get(end);
    if (!b) return null;
    const right = snowfall(b);
    if (!right) return null;
    if (hourly) total+=right.cm;
    else {
      const a = byTime.get(end-step*hour);
      const left = a && snowfall(a);
      if (!left) return null;
      total+=step*(left.cm+right.cm)/2;
    }
  }
  return hours%step===0 ? total : null;
}

export function winterImpacts(rows:Sample[]) {
  const has = (...codes:number[]) => rows.some(s=>(s.rate>0 || !!s.snowCm) && s.types.some(t=>codes.includes(t)));
  return {
    snow:has(5,6,7), ice:has(3,8,12), wet:has(6,7),
    peak:Math.max(0,...rows.map(s=>snowfall(s)?.cm??0)),
  };
}
