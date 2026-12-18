import { CAT_ORDER, catFromCeiling, catFromVis, ceilingOf } from '../../shared/flightcat';
import { parseMetar } from '../../shared/metar';
import { overlaysAt, parseTaf, prevailingAt } from '../../shared/taf';
import type { Conditions, FlightCat, Metar, Taf, TafGroup, TafSegment } from '../../shared/types';
import type { Summary } from '../overview';
import { fresh, z } from './model';

export type WxRecord = { at: number; id: string; taf: string; metar: string };
export type MatchState = 'missing' | 'transition' | 'aligned' | 'conditional' | 'better' | 'worse' | 'early' | 'late' | 'different';
const hour = 3600000;
const rank = (cat: FlightCat) => CAT_ORDER.indexOf(cat);
const time = Date.parse;

function validTaf(t: Taf | null, id: string, at: number): t is Taf {
  return !!t && t.station === id && !t.errors.length && time(t.issued) <= at &&
    time(t.validFrom) < time(t.validTo) && time(t.validTo) > at &&
    !/\b(?:CNL|NIL)\b/.test(t.raw.split(' RMK')[0]) &&
    t.groups.every(g => time(g.from) < time(g.to)) &&
    t.prevailing.length > 0 && t.prevailing.every((s, i) =>
      time(s.from) === time(i ? t.prevailing[i - 1].to : t.validFrom) && time(s.from) < time(s.to)) &&
    t.prevailing.at(-1)?.to === t.validTo;
}

function validMet(m: Metar | null, id: string, at: number): m is Metar {
  return !!m && m.station === id && time(m.time) <= at && !m.errors.includes('missing observation time') &&
    !/\bNIL\b/.test(m.raw);
}

// Missing sky or visibility must never become evidence of a VFR forecast hit.
function category(s: TafSegment | Metar) {
  const c = 'cond' in s ? s.cond : s;
  return !s.cat.partial && (c.cavok || c.clouds.length) && Number.isFinite(c.vis?.sm) ? s.cat.cat : null;
}

// Same 25 kt screen as the quarter-hour impact view. Compare METAR and TAF
// in their native wind conventions. Do not substitute a magnetic sensor.
function peak(c: Partial<Conditions>) {
  const w = c.wind;
  return w && !w.missing ? Math.max(w.speed, w.gust ?? 0) : null;
}

function details(c: Conditions) {
  const wind = c.wind;
  const speed = wind && !wind.missing
    ? (wind.variable ? 'VRB' : String(wind.dir ?? 0).padStart(3, '0')) +
      String(wind.speed).padStart(2, '0') + (wind.gust == null ? '' : 'G' + wind.gust) + 'KT' : '';
  const clouds = c.clouds.filter(l => ['BKN', 'OVC', 'VV'].includes(l.cover) || l.type === 'CB')
    .map(l => l.cover + (l.baseFt == null ? '///' : String(l.baseFt / 100).padStart(3, '0')) + (l.type || ''));
  return [speed, c.vis?.raw, ...c.wx, ...clouds].filter(Boolean).join(' ');
}

function overlayName(g: TafGroup) {
  return (g.kind === 'PROB' ? 'PROB' + g.prob + (g.probTempo ? ' TEMPO' : '') : 'TEMPO') +
    ' ' + z(g.from) + '–' + z(g.to);
}

// Require an explicitly changed field. A wind-only TEMPO must not explain an
// IFR observation just because it inherited an IFR ceiling from the TAF.
function compatible(g: TafGroup, main: TafSegment, obs: Metar) {
  const s = g.stated;
  const cues: string[] = [];
  let explains = false;
  if (s.vis && Number.isFinite(s.vis.sm)) {
    const v = catFromVis(s.vis);
    if (v && v === obs.cat.byVis && v !== main.cat.byVis) {
      cues.push('VIS ' + v);
      explains ||= v === obs.cat.cat;
    }
  }
  if (s.clouds && !s.clouds.some(l => ['BKN','OVC','VV'].includes(l.cover) && l.baseFt == null)) {
    const c = catFromCeiling(ceilingOf(s.clouds));
    if (c === obs.cat.byCeiling && c !== main.cat.byCeiling) {
      cues.push('CIG ' + c);
      explains ||= c === obs.cat.cat;
    }
  }
  for (const code of s.wx ?? []) {
    if (obs.wx.includes(code) && !main.cond.wx.includes(code)) cues.push(code);
  }
  const conditionalWind = peak(s), observedWind = peak(obs), prevailingWind = peak(main.cond);
  if (conditionalWind != null && observedWind != null && prevailingWind != null &&
      conditionalWind >= 25 && observedWind >= 25 && prevailingWind < 25)
    cues.push('≥25 KT');
  else if (s.wind?.gust != null && obs.wind?.gust === s.wind.gust && main.cond.wind?.gust !== s.wind.gust)
    cues.push('G' + s.wind.gust + 'KT');
  return { group: overlayName(g), cues, explains };
}

function runs(row: Summary, now: number, history: readonly WxRecord[], observedAt: number) {
  const { icao, wx } = row.v;
  const reports = new Map<number, Metar>();
  const forecasts = new Map<number, Taf>();
  const addMet = (raw: string, at: number, exact = false) => {
    if (!raw || reports.has(at) && exact) return;
    try {
      const m = parseMetar(raw, new Date(at));
      if (!validMet(m, icao, at)) return;
      const t = time(m.time);
      if (t < observedAt && t >= observedAt - 3 * hour && (!exact || at === t) && !reports.has(t)) reports.set(t, m);
    } catch { /* Ignore unreadable historical bulletins. */ }
  };
  for (const r of wx?.recent ?? []) addMet(r.raw, time(r.time), true);
  const seen = new Set<string>();
  const recent = history.filter(p => p.id === icao && p.at <= now && p.at >= now - 36 * hour)
    .sort((a,b) => b.at - a.at);
  for (const p of recent) {
    if (p.metar && !seen.has(p.metar) && p.at >= observedAt - 3 * hour) {
      addMet(p.metar, p.at);
      seen.add(p.metar);
    }
    if (!p.taf || seen.has(p.taf)) continue;
    seen.add(p.taf);
    try {
      const t = parseTaf(p.taf, new Date(p.at));
      if (validTaf(t, icao, p.at) && !forecasts.has(time(t.issued))) forecasts.set(time(t.issued), t);
    } catch { /* The remaining archive stays usable. */ }
  }
  return {
    previous: [...reports.values()].sort((a,b) => time(b.time)-time(a.time)).slice(0, 3),
    older: [...forecasts.values()].sort((a,b) => time(b.issued)-time(a.issued)),
  };
}

// Compare exact shared instants, not the same group number or lead time.
// The forecast issue and the start of its BASE group are not WX changes.
function outlook(taf: Taf, at: number) {
  const seg = prevailingAt(taf, new Date(at));
  if (!seg || !category(seg)) return '';
  const main = [seg.transition ? 'BECMG '+z(seg.from)+'–'+z(seg.to) : '', category(seg), details(seg.cond)];
  const groups = overlaysAt(taf, new Date(at)).map(g => overlayName(g) + ' ' +
    g.tokens.filter(t => !['period','group'].includes(t.kind)).map(t => t.text).join(' ')).sort();
  return [...main.filter(Boolean), ...groups].join(' · ');
}

function revisions(old: Taf | undefined, current: Taf | null, now: number) {
  if (!current || !old) return null;
  const from = Math.max(now, time(current.validFrom), time(old.validFrom));
  const to = Math.min(now + 6 * hour, time(current.validTo), time(old.validTo));
  if (to <= from) return null;
  const cuts = new Set<number>([from,to]);
  for (const t of [old,current]) for (const g of [...t.groups,...t.prevailing]) {
    for (const at of [time(g.from), time(g.to)]) if (from < at && at < to) cuts.add(at);
  }
  const points = [...cuts].sort((a,b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i];
    const before = outlook(old, start), after = outlook(current, start);
    if (!before || !after) return null;
    if (before !== after) return { old:old.issued, from:start, to:points[i+1], before, after };
  }
  return { old:old.issued, from, to, before:'', after:'' };
}

// Early and late refer only to documented category changes. A single report
// below prevailing cannot establish onset or a failed improvement.
function timing(taf: Taf, main: TafSegment, obs: Metar, previous?: Metar) {
  const current = category(obs), expected = category(main), prior = previous && category(previous);
  const at = time(obs.time);
  if (!current || !expected || !prior || !previous || at-time(previous.time)>2*hour) return;
  const index = taf.prevailing.indexOf(main);
  const next = taf.prevailing[index+1];
  const onset = next && time(next.from);
  if (prior === expected && next && category(next) === current && onset - at <= 6 * hour &&
      next.cat.drivers.some(driver => obs.cat.drivers.includes(driver)) &&
      time(previous.time) >= time(main.from) && time(previous.time) >= time(taf.issued))
    return { state: 'early' as const, at:onset };
  const start = time(main.from);
  const prev = taf.prevailing[index-1];
  const before = prev?.transition ? taf.prevailing[index-2] : prev;
  if (before && category(before) === prior && rank(prior) > rank(expected) &&
      start <= at && at-start <= 2*hour && time(previous.time) >= time(before.from) &&
      time(previous.time) < start && time(previous.time) >= time(taf.issued) &&
      before.cat.drivers.some(d=>obs.cat.drivers.includes(d)) && prior === current)
    return { state: 'late' as const, at:start };
}

export function confidence(row: Summary | undefined, now: number, history: readonly WxRecord[] = []) {
  const v = row?.v;
  const m = row && v && fresh(row,'METAR') && !v.metarStale && validMet(v.metar,v.icao,now) ? v.metar : null;
  const live = row && v && fresh(row,'TAF') && !v.tafExpired && validTaf(v.taf,v.icao,now) ? v.taf : null;
  const at = m ? time(m.time) : NaN;
  const { older,previous } = row ? runs(row,now,history,at) : { older:[], previous:[] };
  const prior = live ? older.filter(t=>time(t.issued)<time(live.issued)) : [];
  const revision = revisions(prior[0], live, now);
  // A newer AMD, including one issued in the report's own minute, cannot
  // validate a past observation. A previous run must also cover that instant.
  const taf = m && live ? [live,...prior].find(t=>time(t.issued)<at && time(t.validFrom)<=at && time(t.validTo)>at) : null;
  const main = taf ? prevailingAt(taf,new Date(at)) : null;
  const obs = m ? category(m) : null;
  const forecast = main ? category(main) : null;
  const observedWind = m && peak(m);
  const prevailingWind = main && !main.transition ? peak(main.cond) : null;
  const windCrossing = observedWind != null && prevailingWind != null && (observedWind >= 25) !== (prevailingWind >= 25)
    ? { observed: observedWind, expected: prevailingWind } : null;
  const matches = m && main && taf && obs && forecast && !main.transition ?
    overlaysAt(taf,new Date(at)).map(g=>compatible(g,main,m)).filter(hit=>hit.cues.length) : [];
  let state: MatchState = 'missing';
  let changeAt: number | undefined;
  if (obs && forecast && m && main && taf) {
    if (main.transition) state = 'transition';
    else if (matches.some(hit=>hit.explains) || (obs===forecast && matches.length)) state='conditional';
    else if (rank(obs)>rank(forecast)) {
      const shift = timing(taf,main,m,previous[0]);
      state = shift?.state ?? 'worse';
      changeAt = shift?.at;
    }
    else if (rank(obs)<rank(forecast)) state='better';
    else if (windCrossing || m.cat.byVis!==main.cat.byVis || m.cat.byCeiling!==main.cat.byCeiling ||
      m.wx.slice().sort().join(' ')!==main.cond.wx.slice().sort().join(' ')) state='different';
    else state='aligned';
  }
  return {
    state, obs, forecast, changeAt, matches, revision, windCrossing,
    trend:m ? [...previous.reverse(),m].map(r=>({time:r.time, cat:category(r), type:r.type, text:details(r)})) : [],
    observedAt:m?.time, issued:taf?.issued, latest:live?.issued, archived:!!taf && taf!==live,
    prevailing:main ? details(main.cond) : '', transition:main?.transition ? z(main.from)+'–'+z(main.to) : '',
  };
}
