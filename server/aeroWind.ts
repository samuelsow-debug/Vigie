// Wind stations and their observation clock are independent of the runway table.
// These labels and runway IDs are checked against the visible station notes on every read.
import { parseFieldReport, visibleTime, WIND_AGE, type FieldWind } from '../shared/airfield';

const stations: Record<string, Record<string, string[]>> = {
  CYUL: { CYUL: ['06L','06R','24L','24R'] },
  CYYZ: { 'South field': ['06L','06R','24L','24R','33L','33R'], 'North field': ['05','15L','15R','23'] },
  CYYC: { 'South field': ['08','11','26','29','35L','35R'], 'North field': ['17L','17R'] },
  CYVR: { 'South field': ['08R','13','26L','31'], 'RWY 08L': ['08L'], 'RWY 26R': ['26R'] },
};
export const aeroStations = (icao:string) => Object.hasOwn(stations,icao) ? Object.keys(stations[icao]) : [];

function peak(s:string, gust:boolean, tail:boolean) {
  const parts = /^([+-]?\d{1,3})\s*kts?(?:\s*G\s*([+-]?\d{1,3})\s*kts?)?$/i.exec(s.trim());
  if (!parts || (gust && !parts[2])) return null;
  const numbers = parts.slice(1).filter(Boolean);
  if (tail && numbers.some(n=>Number(n)!==0 && !/^[+-]/.test(n))) return null;
  if (!tail && numbers.some(n=>Number(n)<0)) return null;
  return Math.max(0,...numbers.map(n=>tail ? -Number(n) : Number(n)));
}

export function windFromDisplay(icao:string, station:string, text:string, rows:string[][], now:number): FieldWind | null {
  if (!aeroStations(icao).includes(station)) return null;
  const body = text.replace(/\u00a0/g,' ');
  if (!body.includes('NC-Aeroview - '+icao) || !body.includes('\n'+icao+' - ')) return null;
  // Only the observation immediately above the altimeter. Never read an ATIS,
  // crosswind component, page clock or the separate runway update time as wind.
  const match = body.match(/(?:^|\n)\s*((?:\d{3}°|VRB)\s*\d{1,3}\s*kts?(?:\s*G\s*\d{1,3}\s*kts?)?|CALM)\s*Altimeter:[^\n]*\n\s*Wind Data Last Updated at\s*(\d{4}-\d\d-\d\d) (\d\d:\d\d)Z/i);
  if (!match) return null;
  const observedAt = match[2]+'T'+match[3]+':00Z';
  if (!visibleTime(observedAt,now,WIND_AGE)) return null;
  const data = /^CALM$/i.test(match[1]) ? ['','000','0',''] :
    /^(?:(\d{3}|VRB)°?)\s*(\d{1,3})\s*kts?(?:\s*G\s*(\d{1,3})\s*kts?)?$/i.exec(match[1]);
  if (!data) return null;
  const [,d,s,g]=data;
  const notes = [...body.matchAll(/for runway\s+([\dLRC/, and]+?)\s*,?\s*the preferred wind is the (.*?) wind\./gi)];
  // A different assignment, a missing selector or a new station must not put
  // a plausible reading on the wrong runway end. Fail closed on changed notes.
  const others = aeroStations(icao).filter(n=>n!==station);
  if (notes.length !== others.length) return null;
  for (const label of others) {
    const note = notes.find(m=>m[2].toLowerCase()===label.toLowerCase());
    if (!note) return null;
    const ids = [...note[1].matchAll(/(\d\d)([LRC])?(?:\/([LRC]))?/gi)].flatMap(([,n,a,b])=>b ? [n+a,n+b] : [n+(a??'')]);
    if (ids.sort().join() !== [...stations[icao][label]].sort().join()) return null;
  }
  if (rows[0]?.join('|') !== 'Runway|+/- Wind|Cross Wind') return null;
  const runways=stations[icao][station].filter(id=>rows.filter(c=>c[0]===id).length===1);
  const peaks: FieldWind['peaks'] = {};
  for (const id of runways) {
    const [,head='',cross='']=rows.find(c=>c[0]===id)!;
    peaks[id]={crossKt:peak(cross,!!g,false),tailKt:peak(head,!!g,true)};
  }
  if (!runways.length) return null;
  // The four wind roses identify the observation as DEG MAG. Never apply METAR's true reference here.
  const w={station,runways,peaks,observedAt,from:d.toUpperCase()==='VRB'?'VRB':Number(d),
    reference:'M',speedKt:Number(s),gustKt:g ? Number(g) : null};
  try { return parseFieldReport({icao,rvr:[],winds:[w]},icao).winds[0]; }
  catch { return null; }
}
