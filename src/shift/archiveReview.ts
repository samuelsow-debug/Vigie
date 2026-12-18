import { quarter, type Capture, type CaptureRow } from '../../shared/archive';
import type { CatResult, Conditions } from '../../shared/types';
import { parseMetar } from '../../shared/metar';
import { overlaysAt, parseTaf, prevailingAt } from '../../shared/taf';

type Entry = Pick<Capture, 'at' | 'source'> & { row: CaptureRow };
const startAt = (at:number) => Math.ceil(at / quarter) * quarter;
const date = (t:number|null):t is number => t != null && t > 0 && Number.isSafeInteger(t) && t < 8.64e15;
const count = (x:number|null|undefined) => x != null && x >= 0 && Number.isSafeInteger(x) ? x : null;
const rate = (x:number|null|undefined) => x != null && x >= 0 && x <= 500 && Number.isFinite(x) ? x : null;

export function archiveSeries(points:readonly Capture[], id:string, now:number) {
  const entries:Entry[] = [];
  const seen = new Set<string>();
  for (const p of points) {
    const key = p.at+'-'+p.source;
    if (!date(p.at) || p.at > now || seen.has(key)) continue;
    const rows = p.rows.filter(r => r.id === id);
    if (rows.length !== 1) continue;
    seen.add(key);
    entries.push({at:p.at, source:p.source, row:rows[0]});
  }
  return entries.sort((a,b) => b.at-a.at || a.source.localeCompare(b.source));
}

export function suggestedPoint(history:Entry[], now:number) {
  // A completed two-hour horizon is more useful in Post-ops than a new capture.
  const latest = history.find(e=>date(e.row.updated) && e.row.updated <= e.at)?.row.updated;
  return history.find(x => startAt(x.at)+8*quarter <= Math.min(latest ?? now,now) && x.row.updated != null && history[0].at > x.at)
    ?? history.at(-1);
}

function explicit(c:Conditions, result:CatResult) {
  return !result.partial && (c.cavok || (c.clouds.length && Number.isFinite(c.vis?.sm))) ? result.cat : null;
}

function read<T>(parser:(input:string, at:Date)=>T, raw:string, at:number) {
  try { return raw ? parser(raw,new Date(at)) : null; } catch { return null; }
}

function compareWeather(base:Entry, later:Entry[], from:number, until:number) {
  const raw = base.row.taf, id = base.row.id;
  const parsed = read(parseTaf,raw,base.at);
  const taf = parsed?.station === id && !parsed.errors.length && Date.parse(parsed.issued) <= base.at &&
    !/\b(CNL|NIL)\b/.test(parsed.raw.split(' RMK')[0]) ? parsed : null;
  const seen = new Set<number>();
  const reports = [];
  for (const {at,row} of later) {
    if (!row.metar) continue;
    const obs = read(parseMetar,row.metar,at);
    if (!obs || obs.station !== id || obs.errors.length || /\bNIL\b/.test(obs.raw)) continue;
    const t = Date.parse(obs.time);
    if (!date(t) || t <= base.at || t < from || t >= until || t > at || seen.has(t)) continue;
    seen.add(t);
    const main = taf && prevailingAt(taf,obs.time);
    const overlays = taf ? overlaysAt(taf,obs.time).map(g =>
      [g.kind === 'PROB' ? 'PROB'+g.prob+(g.probTempo?' TEMPO':'') : 'TEMPO',explicit(g.cond,g.cat)].join(' ').trim()) : [];
    reports.push({ at:t, report:obs.type, raw:obs.raw, observed:explicit(obs,obs.cat),
      forecast:main && !main.transition ? explicit(main.cond, main.cat) : null,
      transition:!!main?.transition, overlays });
  }
  return {taf:taf?.raw ?? '', issued:taf ? Date.parse(taf.issued) : null, reports:reports.sort((a,b)=>a.at-b.at)};
}

// AADC estimates must be the ones available before that quarter began.
// Actual counts may appear later, but only for the exact same UTC interval.
function slot(entry:Entry, at:number) {
  const updated = entry.row.updated;
  if (!date(updated) || updated > entry.at) return null;
  const matches = entry.row.slots.filter(s => s.at === at);
  if (matches.length !== 1) return null;
  return { updated, value:matches[0] };
}

function compareSlot(base:Entry, later:Entry[], at:number) {
  const initial = slot(base, at);
  let before = null, after = null;
  for (const e of later) {
    const s = slot(e,at);
    if (!s || initial && s.updated <= initial.updated) continue;
    if (e.at <= at && initial && (!before || s.updated > before.updated)) before = s;
    if (s.updated >= at+quarter && (!after || s.updated > after.updated)) after = s;
  }
  return {
    at, demand:count(initial?.value.demand), fsm:rate(initial?.value.fsm),
    revised:rate(before?.value.fsm), revisedAt:before?.updated ?? null,
    arrived:after && after.value.arrived===after.value.demand ? count(after.value.arrived) : null,
    reported:after?.updated ?? null,
  };
}

function sum(values:Array<number|null>) {
  return values.every(v=>v!=null) ? values.reduce((total,v)=>total+v,0) : null;
}

export function reviewArchive(history:Entry[], base:Entry) {
  const from = startAt(base.at), until = from + 8*quarter;
  // Later records include post-period publications that still carry the original buckets.
  const later = history.filter(e=>e.at > base.at && e.row.id === base.row.id && e.at <= until + 2*3600_000);
  const slots = Array.from({length:8},(_,i)=> compareSlot(base,later,from + i*quarter));
  const arrived = sum(slots.map(s=>s.arrived)), demand = sum(slots.map(s=>s.demand));
  const configs: {at:number;config:string}[] = [];
  for (const e of [base,...later.slice().reverse()]) {
    const {atisAt,config} = e.row;
    if (!config || !date(atisAt) || atisAt > e.at || atisAt >= until || (e !== base && atisAt <= base.at)) continue;
    const prev = configs.at(-1);
    if (!prev || atisAt > prev.at && config !== prev.config) configs.push({at:atisAt,config});
  }
  return {from,until,slots,demand,arrived,delta:arrived!=null && demand!=null ? arrived-demand : null,
    covered:slots.filter(s=>s.arrived!=null).length, configs, wx:compareWeather(base,later,from,until)};
}
