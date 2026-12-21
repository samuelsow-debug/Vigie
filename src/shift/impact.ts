import type { AarPlan, DemandAirport } from '../../shared/aadc';
import type { Summary } from '../overview';
import type { Sheet } from '../cpt';
import { fresh, type L, when, z } from './model';
import { makeSlots, Q, simulateFlow, type Choice, type Flow, type Scenario, type Slot } from './impactCapacity';
import type { BaselineRow } from './impactHistory';
import { observe, wxSlots, type WxSlot } from './impactWx';

export const horizon = 24;
export const width = 8;
export type Point = Slot & WxSlot;
export type WindowKind = 'main' | 'conditional' | 'demand' | 'unknown';
export type Pressure = { from:number; until:number; kind:WindowKind; peak:number; at:number };
export const n = (x:number|null) => x == null ? '—' : String(+x.toFixed(2));
/** A period near `now`, in the way the rest of Vigie writes it: 2300Z–1300Z +1 (+1 = tomorrow, UTC). */
export const nearSpan = (a: number, b: number, now: number) => {
  const day = (x: number) => Math.floor(x / 86400000) - Math.floor(now / 86400000);
  const at = (x: number) => z(x) + (day(x) ? ` ${day(x) > 0 ? '+' : '−'}${Math.abs(day(x))}` : '');
  return at(a) + '–' + at(b);
};
export const span = (a:number,b:number) =>
  Math.floor(a/86400000) === Math.floor(b/86400000) ? z(a)+'–'+z(b) : when(a)+'–'+when(b);
const stamp = (s?:string|null) => s && Number.isFinite(Date.parse(s)) ? z(s) : '';

/** Only measured demand and published FSM rates contribute to screening. */
export function findWindows(points:Point[]):Pressure[] {
  const windows:Pressure[] = [];
  for (const p of points) {
    if (p.demand == null || p.fsm == null) continue;
    const excess = p.demand - p.fsm / 4;
    if (excess <= 0) continue;
    const kind = p.missing ? 'unknown' : p.hazard ? 'main' : p.possible ? 'conditional' : 'demand';
    const last = windows.at(-1);
    if (last && last.until === p.at && last.kind === kind) {
      last.until += Q;
      if (excess > last.peak) { last.peak = excess; last.at = p.at; }
    } else windows.push({ from:p.at, until:p.at+Q, kind, peak:excess, at:p.at });
  }
  return windows;
}
export const combined = (p:Pressure) => p.kind === 'main' || p.kind === 'conditional';
export function hubData(id:string, row:Summary|undefined, data:DemandAirport|undefined, spec:AarPlan,
  sheet:Sheet|undefined, now:number) {
  if (row?.v.icao !== id) row = undefined;
  if (data?.icao !== id) data = undefined;
  const start = Math.floor(now / Q)*Q;
  const wx = wxSlots(row, start, 48);
  const all = makeSlots(row, data, spec, sheet, start, 48, now).map((s,i) => ({...s,...wx[i]}));
  const atis = row?.v.atis;
  const ok = row && atis && fresh(row,'ATIS') && atis.station===id && !atis.stationMismatch;
  const config = ok && row ? [
    !atis.arrInferred && row.v.arr.length && 'ARR '+[...row.v.arr].sort().join('/'),
    row.v.dep.length && 'DEP '+[...row.v.dep].sort().join('/'),
  ].filter(Boolean).join(' · ') : '';
  const atisStamp = ok ? ['ATIS',atis.source === 'manual' && 'MAN',stamp(atis.broadcastTime)].filter(Boolean).join(' ') : '';
  const snapshot:BaselineRow = {id, config, slots:all.map(({at,demand,fsm,main,conditional}) =>
    ({at,demand,fsm,main,conditional}))};
  const points = all.filter(s=>s.at>=now);
  const six = points.slice(0,horizon);
  const windows = findWindows(six);
  const isStale = !!row?.d.stale || (!!data?.updated && !(Math.abs(now-Date.parse(data.updated))<=600000));
  return { id, snapshot, points, windows, config, atisStamp, observed:observe(row),
    taf:row && row.v.taf?.station===id && fresh(row,'TAF') ? stamp(row.v.taf.issued) : '',
    fetched:stamp(row?.d.fetchedAt), updated:stamp(data?.updated), stale:isStale,
    partial:six.some(p=>p.missing || p.demand==null || p.fsm==null),
    monitored:!!row?.includeDemand, available:!!row, first:windows.find(combined) ?? windows[0] };
}
export type Hub = ReturnType<typeof hubData>;

export function blocks(points:Point[], label:(p:Point)=>string) {
  const result:{from:number;until:number;text:string;point:Point}[]=[];
  for (const p of points) {
    const text=label(p), prev=result.at(-1);
    if (prev && prev.text===text && prev.until===p.at) prev.until+=Q;
    else result.push({from:p.at,until:p.at+Q,text,point:p});
  }
  return result;
}
export const wxBlocks = (points:Point[]) => blocks(points,p=>[p.main,p.conditional].filter(Boolean).join(' · '));
export const sourceLabel = (choice:Choice,l:L) => choice==='fsm' ? 'FSM' : choice==='cpt' ?
  l('Reviewed CPT','CPT vérifié') : l('My AAR','Mon AAR');
export const recovery = (f:Flow,l:L) => !f.complete ? '—' : f.clearAt!==null ? z(f.clearAt) :
  f.peak ? l('Beyond 2 h','Après 2 h') : l('No queue','Sans file');
export type Study = { from:number; raw:string; duration:number; choice:Choice };
export const blankStudy = ():Study => ({from:0,raw:'',duration:4,choice:'fsm'});
export function analyse(hub:Hub,study:Study) {
  const i = hub.points.findIndex(p=>p.at===study.from);
  const expired = !!study.from && (i<0 || i>=horizon);
  const {raw,choice,duration} = expired ? blankStudy() : study;
  const index = expired || i<0 ? 0 : i;
  const points = hub.points.slice(index,index+width);
  const from = points[0].at, until = from+width*Q;
  const invalid = !Number.isInteger(duration) || duration<1 || duration>width ||
    (raw!=='' && (!/^\d{1,3}(?:\.\d{1,2})?$/.test(raw) || Number(raw)>500));
  const test:Scenario|undefined = raw && !invalid ? {from,until:from+duration*Q,aar:Number(raw)} : undefined;
  const reference=simulateFlow(points,'fsm');
  const trial=!invalid && (choice!=='fsm' || test) ? simulateFlow(points,choice,test) : null;
  return {points,from,until,index,choice,duration,raw,test,reference,trial,expired,invalid};
}
export type Analysis = ReturnType<typeof analyse>;

export function guide(h:Hub,a:Analysis,l:L) {
  const {points,reference,trial,choice,test,from,until}=a;
  const period=span(from,until);
  const facts:string[]=[];
  const questions:{unit:string;text:string}[]=[];
  const windows=findWindows(points);
  const target=windows.find(combined) ?? windows[0];
  const main=wxBlocks(points);
  const weather=main.find(b=>target && combined(target) && b.from<=target.at && b.until>target.at)
    ?? main.find(b=>b.point.hazard || b.point.possible);
  if (h.config) facts.push(h.atisStamp+' · '+h.config);
  if (h.observed) facts.push(h.observed);
  if (weather) facts.push('TAF '+h.taf+' · '+span(weather.from,weather.until)+' · '+weather.text);
  if (points.some(p=>p.missing)) facts.push(l('Incomplete TAF coverage','Couverture TAF incomplète'));
  const total=points.every(p=>p.demand!=null) ? points.reduce((sum,p)=>sum+p.demand!,0) : null;
  const rates=blocks(points,p=>'AAR'+n(p.fsm)).map(b=>z(b.from)+' '+b.text).join(' → ');
  if (total!=null) facts.push('AADC '+(h.updated||h.fetched)+' · '+total+l(' arrivals / 2 h',' arrivées / 2 h')+' · FSM '+rates);
  if (target) {
    const p=points.find(s=>s.at===target.at)!;
    facts.push(z(p.at)+' · '+p.demand+l(' arrivals vs ',' arrivées pour ')+n(p.fsm!/4)+' / 15 min · FSM AAR'+p.fsm);
  }
  const describe = (f:Flow) => !f.complete ? l('Incomplete data','Données incomplètes') :
    !f.peak ? recovery(f,l) : l('modelled peak ','pic simulé ')+n(f.peak)+' · '+z(f.peakAt!)+l(' · clear ',' · résorption ')+recovery(f,l);
  facts.push('FSM · '+describe(reference));
  if (trial) {
    const details=blocks(points,p=>n(trial.rows[(p.at-from)/Q].rate)).map(b=>z(b.from)+' AAR'+b.text).join(' → ');
    facts.push(l('Simulation only','Simulation uniquement')+' · '+sourceLabel(choice,l)+' · '+details+' · '+describe(trial));
  }
  const cmac = ['CYUL','CYYZ'].includes(h.id) ? l('CMAC East','CMAC Est') : l('CMAC West','CMAC Ouest');
  if (weather) {
    const t = span(weather.from,weather.until);
    questions.push({unit:cmac,text:!weather.point.hazard && weather.point.possible ?
      l('How likely is the conditional group at '+t+', and for how long?', 'Quelle est la probabilité du groupe conditionnel de '+t+' et sa durée probable ?') :
      l('What is the timing confidence for '+t+' and when could conditions improve?', 'Quelle confiance accorder à la plage '+t+' et quand prévoir une amélioration ?')});
  } else if (points.some(p=>p.missing)) questions.push({unit:cmac,text:l('Can you confirm the forecast for '+period+'?', 'Pouvez-vous confirmer les prévisions pour '+period+' ?')});
  const t=target ? span(target.from,target.until) : period;
  const aar=points.find(p=>p.at===(target?.at??from))?.fsm;
  const capacity=aar!=null ? 'AAR'+aar : l('the arrival rate','le taux d’arrivée');
  questions.push({unit:'ODM',text:h.config.includes('ARR ') && h.config.includes('DEP ') && aar!=null ?
    l('Can '+h.config+' sustain '+capacity+' at '+t+'?', h.config+' permet-elle de maintenir '+capacity+' sur '+t+' ?') :
    l('Which arrival and departure runways and AAR are confirmed for '+t+'?', 'Quelles pistes ARR et DEP et quel AAR sont confirmés pour '+t+' ?')});
  if (target || trial?.peak) questions.push({unit:'NTMU',text:
    (test ? l('If AAR','Si AAR')+test.aar+l(' applies until ',' est appliqué jusqu’à ')+z(test.until)+', ' :
      !target ? l('Under the simulated rates, ','Avec les taux simulés, ') : '')+
    l('which flows would be affected at '+t+' and what are the delays by option?', 'quels flux seraient touchés sur '+t+' et quels délais prévoit-on par option ?')});
  else if (total==null) questions.push({unit:'NTMU',text:l('Can you confirm arrival demand over '+period+'?', 'Pouvez-vous confirmer la demande à l’arrivée sur '+period+' ?')});
  return {id:h.id,from,until,facts,questions};
}
