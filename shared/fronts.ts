import { hour } from './modelForecast';

export const frontTypes = ['COLD','WARM','OCFNT','STNRY'] as const;
export type FrontType = typeof frontTypes[number];
export interface Front { type:FrontType; points:[number,number][] }
export interface Chart { at:number; fronts:Front[] }

// WPC coded surface progs use tenths of degrees north and west. The
// longitude field is three or four digits. Never bridge an invalid point.
export function parseFronts(text:string):Chart[] {
  const charts:Chart[] = [];
  let chart:Chart | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('SURFACE PROG')) {
      chart = undefined;
      const m = /^SURFACE PROG VALID (\d{4})(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(line);
      if (!m) continue;
      const at = Date.parse(m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+'Z');
      if (!Number.isFinite(at)) continue;
      chart = {at,fronts:[]};
      charts.push(chart);
      continue;
    }
    const [kind,...tokens] = line.split(/\s+/);
    const type = frontTypes.find(t=>t===kind);
    if (!chart || !type || tokens.length<2) continue;
    const points:Front['points'] = [];
    for (const token of tokens) {
      if (!/^\d{6,7}$/.test(token)) break;
      const lat = Number(token.slice(0,3))/10, lon = -Number(token.slice(3))/10;
      if (lat>90 || lon < -180) break;
      points.push([lat,lon]);
    }
    if (points.length===tokens.length) chart.fronts.push({type,points});
  }
  return charts.filter(c=>c.fronts.length).sort((a,b)=>a.at-b.at);
}

// Only display issued positions. Never extrapolate past the final chart.
export function nearestChart(charts:Chart[], at:number) {
  if (!charts.length || at>charts[charts.length-1].at) return;
  const nearest = charts.reduce((a,b)=>Math.abs(at-b.at)<Math.abs(at-a.at)?b:a);
  return Math.abs(nearest.at-at)<=3*hour ? nearest : undefined;
}
