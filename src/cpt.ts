// Local, reviewed CPT inputs. Never merge these with AADC rates, personal overrides or GDP models.
import type { DemandAirport } from '../shared/aadc';
import type { HourCheck } from '../shared/capacity';
import type { L } from './shift/model';

export const fields = ['plan','mode','fromZ','untilZ','aar','dep','arrRwy','depRwy','wind','mrs','intervalSec','dpd','primary','secondary'] as const;
export type Row = Record<typeof fields[number], string>;
export type Sheet = { date: string; rows: Row[]; reviewed?: number };
export type Window = { from: number; to: number; row?: Row };
const H = 3600000;
export const csvHeader = ['icao','date',...fields].join(',');
export const blankRow = (): Row => Object.fromEntries(fields.map(f => [f, ''])) as Row;
export const day = (ms:number) => new Date(ms).toISOString().slice(0,10);
export const hh = (ms:number) => new Date(ms).toISOString().slice(11,16).replace(':','');
export const interval = (w: Window) => hh(w.from) + '–' + (day(w.from) === day(w.to) ? hh(w.to) : '2400') + 'Z';

export function parseSheet(text: string, airport: string, l: L): Sheet {
  const lines = text.replace(/^\uFEFF/, '').replace(/^[\r\n]+|[\r\n]+$/g,'').split(/\r?\n/);
  const cols = lines.shift()?.replace(/\t/g, ',').toLowerCase();
  if (cols !== csvHeader.toLowerCase() || !lines.length || lines.length > 40)
    throw Error(l('Use the Vigie CPT columns and 1–40 rows.', 'Utilisez les colonnes CPT de Vigie et 1 à 40 lignes.'));
  let date = '';
  const rows = lines.map((line, i) => {
    const [id, stamp, ...cells] = line.split(/[,\t]/).map(x => x.trim().replace(/^"([^"]*)"$/, '$1'));
    if (id.toUpperCase() !== airport || !stamp || (i && stamp !== date) || cells.length !== fields.length)
      throw Error(l('Check airport, date and column count on line ', 'Vérifiez l’aéroport, la date et les colonnes à la ligne ') + (i+2));
    date = stamp;
    return Object.fromEntries(fields.map((f,j) => [f, cells[j]])) as Row;
  });
  return { date, rows };
}

export function csv(icao:string, s:Sheet) {
  return [csvHeader,...s.rows.map(r=>[icao,s.date,...fields.map(f=>r[f].trim())].join(','))].join('\r\n');
}

function minutes(time:string, end = false) {
  if (end && time === '2400') return 1440;
  return /^([01]\d|2[0-3])[0-5]\d$/.test(time) ? Number(time.slice(0,2))*60 + Number(time.slice(2)) : -1;
}
const rate = (x:string) => /^\d{1,3}(\.\d)?$/.test(x) && Number(x) <= 500;
export function checkSheet(s:Sheet, l:L): { error: string; windows: Window[] } {
  const fail = (error:string) => ({error, windows: []});
  const midnight = Date.parse(s.date + 'T00:00Z');
  if (!Number.isFinite(midnight) || day(midnight) !== s.date) return fail(l('Check the UTC date.', 'Vérifiez la date UTC.'));
  if (!s.rows.length || s.rows.length > 40) return fail(l('Enter 1–40 periods.', 'Saisissez 1 à 40 périodes.'));
  const periods:Window[] = [];
  for (const [i,row] of s.rows.entries()) {
    const n = l('Row ', 'Ligne ') + (i+1) + ' · ';
    const a = minutes(row.fromZ), b = minutes(row.untilZ,true);
    if (a < 0 || b <= a) return fail(n+l('Use HHMM in UTC. End after start, up to 2400.', 'Heures UTC HHMM, fin après le début, jusqu’à 2400.'));
    if (!row.plan.trim() || !row.mode.trim()) return fail(n+l('Enter a plan name and mode.', 'Indiquez le plan et le mode.'));
    if (!rate(row.aar) || !rate(row.dep)) return fail(n+l('AAR and DEP must each be 0–500 per hour.', 'AAR et DEP requis, de 0 à 500 par heure.'));
    if (fields.some(f=>row[f].length>50 || /[",\t\r\n]|^\s*[=+\-@]/.test(row[f])))
      return fail(n+l('Use short, plain field values without commas.', 'Utilisez des valeurs courtes, sans virgule.'));
    for (const x of [row.arrRwy,row.depRwy]) {
      if (x && !x.split('/').every(r=>/^(?:RWY\s*)?(?:0[1-9]|[12]\d|3[0-6])[LCR]?$/i.test(r.trim())))
        return fail(n+l('Separate runway ends with / (e.g. 06L/06R).', 'Séparez les pistes par / (p. ex. 06L/06R).'));
    }
    if ([row.mrs,row.intervalSec,row.dpd,row.primary,row.secondary].some(x=>x && !/^\d{1,4}(\.\d{1,3})?$/.test(x)))
      return fail(n+l('Use numbers for spacing and interval, or leave blank.', 'Espacements et intervalle en chiffres ou vides.'));
    periods.push({from:midnight+a*60000,to:midnight+b*60000,row});
  }
  const windows:Window[] = [];
  for (const period of periods.sort((a,b)=>a.from-b.from)) {
    const last = windows.at(-1);
    if (last && last.to > period.from) return fail(l('Periods overlap. Check the times.', 'Chevauchement des périodes. Vérifiez les heures.'));
    if (last && last.to < period.from) windows.push({from:last.to, to:period.from});
    windows.push(period);
  }
  return {error:'',windows};
}

// Rate comparisons use whole-hour source values. Count traffic only for complete, aligned quarter-hours.
export function compare(windows:Window[], d:DemandAirport | null, hours:Pick<HourCheck,'start'|'plan'>[], now:number) {
  return windows.flatMap(w => {
    const slices = [];
    for(let from=w.from; from<w.to;) {
      const start = Math.floor(from/H)*H, to = Math.min(w.to, start+H);
      const current = start >= Math.floor(now/H)*H;
      const buckets = d?.buckets.filter(b => Date.parse(b.start)>=from && Date.parse(b.start)<to) ?? [];
      const times = new Set(buckets.map(b=>Date.parse(b.start)));
      const q = H/4;
      const covered = current && from%q===0 && to%q===0 && buckets.length===(to-from)/q &&
        times.size===buckets.length && [...times].every(t=>t%q===0);
      const demand = covered ? buckets.reduce((n,b)=>n+b.total,0) : null;
      const fsm = current && d ? d.rates.find(r=>Date.parse(r.start)===start)?.aar ?? null : null;
      const vigie = current && d ? hours.find(h=>h.start===start)?.plan ?? null : null;
      const capacity = w.row ? Number(w.row.aar)*(to-from)/H : null;
      slices.push({from,to,row:w.row,fsm,vigie,demand,capacity});
      from=to;
    }
    return slices;
  });
}

export function delta(a:number,b:number) {
  const n = Math.round((b-a)*10)/10;
  return (n>0?'+':'')+n;
}
export function briefNotes(icao:string, s:Sheet, at:number, l:L) {
  if (!s.reviewed || s.date !== day(at)) return '';
  const {windows} = checkSheet(s,l);
  if (!windows.some(w=>w.row && w.to>at)) return '';
  const lines = [icao+' · CPT QA · '+s.date+' · '+l('Reviewed ', 'Vérifié à ')+hh(s.reviewed)+'Z · '+
    l('Confirm with the unit before use.', 'Confirmer auprès de l’unité avant utilisation.')];
  windows.forEach((w,i)=>{
    if (w.to<=at) return;
    const r=w.row, prev=windows[i-1]?.row;
    if (!r) { lines.push(interval(w)+' · '+l('No CPT entry. Confirm rates.', 'Aucune donnée CPT. Confirmer les taux.')); return; }
    const change=prev && Number(prev.dep)!==Number(r.dep) ? ' ('+delta(+prev.dep,+r.dep)+'/h '+l('vs. prior plan','vs plan précédent')+')' : '';
    lines.push(interval(w)+' · '+r.plan+' · '+r.mode+' · AAR '+Number(r.aar)+' · DEP '+Number(r.dep)+change);
  });
  return lines.join('\n');
}
