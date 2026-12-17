// Normalized observations from the approved feed. Never infer a station from geography,
// fill a missing sensor from a reciprocal end, or substitute retrieval time for measurement time.
import type { Wind } from './types';
import { parseRvr, type Rvr } from './rvr';

export type RunwayPeaks = { crossKt: number | null; tailKt: number | null };
export interface FieldWind {
  peaks?: Record<string,RunwayPeaks>;
  station: string;
  runways: string[]; // coverage explicitly supplied by the feed
  observedAt: string;
  from: number | 'VRB';
  reference: 'T' | 'M' | 'unknown';
  speedKt: number;
  gustKt: number | null;
}
export interface EndRvr {
  runway: string;
  observedAt: string;
  ft: [string | null, string | null, string | null];
}
export const aidNames = ['LOC', 'GP', 'DME'] as const;
export const aidStates = ['operational', 'notInUse', 'notApplicable', 'unknown', 'unserviceable'] as const;
export type AidState = typeof aidStates[number];
export interface EndAids {
  runway: string;
  observedAt: string;
  status: Partial<Record<typeof aidNames[number], AidState>>;
}
export interface FieldReport { icao: string; rvr: EndRvr[]; winds: FieldWind[]; aids: EndAids[]; }
export interface FieldResponse { configured: boolean; windOnly?: boolean; airports: Record<string, FieldReport | null> }
export const AID_AGE = 10 * 60_000;
export const RVR_AGE = 10 * 60_000;
export const WIND_AGE = 5 * 60_000;
export const runwayId = /^(?:0[1-9]|[12]\d|3[0-6])[LRC]?$/;
const validTime = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z');

export function visibleTime(s: string, now: number, age: number) {
  const elapsed = now - Date.parse(s);
  return Number.isFinite(elapsed) && elapsed >= -30_000 && elapsed < age;
}
export function feet(raw: unknown): string | null {
  if (raw == null || raw === '' || raw === '—' || raw === '-') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') throw Error('Invalid RVR');
  const s = String(raw).trim().toUpperCase().replace(/\s*(?:FT|[’'])(?=\+?$)/,'').replace(/^([<>PM]?\d)[,\u00a0 ](\d{3})(?=\+?$)/,'$1$2');
  const m = /^([MP<>]?)(\d{1,4})(\+?)$/.exec(s);
  if (!m || (m[1] && m[3]) || +m[2] < 1) throw Error('Invalid RVR');
  const mod = m[1] === 'M' || m[1] === '<' ? '<' : m[1] || m[3] ? '>' : '';
  return mod + Number(m[2]);
}
export function rvrReading(end: string, value: string | null): Rvr | null {
  if (!value) return null;
  const mark = value.startsWith('>') ? 'P' : value.startsWith('<') ? 'M' : '';
  return parseRvr('R' + end + '/' + mark + value.replace(/^[<>]/,'').padStart(4,'0') + 'FT');
}
const knots = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 250;
export function parseFieldReport(input: unknown, expected: string): FieldReport {
  const data = input as FieldReport;
  if (!/^C[A-Z]{3}$/.test(expected) || !data || data.icao !== expected ||
      !Array.isArray(data.rvr) || !Array.isArray(data.winds) || data.rvr.length > 32 || data.winds.length > 32) throw Error('Invalid airfield report');
  const ends = new Set<string>();
  const rvr = data.rvr.map(r => {
    if (!r || typeof r.runway !== 'string' || !runwayId.test(r.runway) || ends.has(r.runway)
      || !validTime(r.observedAt) || !Array.isArray(r.ft) || r.ft.length !== 3) throw Error('Invalid RVR row');
    ends.add(r.runway);
    return { runway: r.runway, observedAt: r.observedAt, ft: r.ft.map(feet) as EndRvr['ft'] };
  });
  const mapped = new Set<string>();
  const winds = data.winds.map(w => {
    if (!w || typeof w.station !== 'string' || !/^[\p{L}\d ._/-]{1,38}$/u.test(w.station) || !w.station.trim()
      || !Array.isArray(w.runways) || !w.runways.length || w.runways.length > 32 || !validTime(w.observedAt)
      || !['T','M','unknown'].includes(w.reference) || !knots(w.speedKt)
      || (w.gustKt != null && (!knots(w.gustKt) || w.gustKt < w.speedKt || !w.speedKt))
      || !(w.from === 'VRB' || (Number.isInteger(w.from) && w.from >= 0 && w.from <= 360))) throw Error('Invalid wind');
    for (const end of w.runways) {
      if (typeof end !== 'string' || !runwayId.test(end) || mapped.has(end)) throw Error('Ambiguous wind station');
      mapped.add(end);
    }
    const peaks: Record<string, RunwayPeaks> = {};
    for (const id of w.runways) {
      const p = w.peaks?.[id];
      if (!p) continue;
      const valid = (x: unknown) => knots(x) && x <= (w.gustKt ?? w.speedKt) ? x : null;
      peaks[id] = { crossKt:valid(p.crossKt), tailKt:valid(p.tailKt) };
    }
    return { ...(Object.keys(peaks).length ? {peaks} : {}), station:w.station.trim(), runways:w.runways, observedAt:w.observedAt, from:w.from, reference:w.reference,
      speedKt:w.speedKt, gustKt:w.gustKt ?? null };
  });
  const covered = new Set<string>();
  if (data.aids != null && (!Array.isArray(data.aids) || data.aids.length > 32)) throw Error('Invalid NAVAIDs');
  const aids = (data.aids ?? []).map(row => {
    if (!row || typeof row.runway !== 'string' || !runwayId.test(row.runway) || covered.has(row.runway) ||
      !validTime(row.observedAt) || !row.status || typeof row.status !== 'object' || Array.isArray(row.status)) throw Error('Invalid NAVAID row');
    covered.add(row.runway);
    const status: EndAids['status'] = {};
    for (const name of aidNames) {
      const value = row.status[name];
      if (value != null) status[name] = aidStates.includes(value) ? value : 'unknown';
    }
    return { runway:row.runway, observedAt:row.observedAt, status };
  });
  return { icao: expected, rvr, winds, aids };
}

export function trueWind(w: FieldWind, variation: number | null): Wind | null {
  if (w.from !== 'VRB' && w.speedKt && (w.reference === 'unknown' || (w.reference === 'M' && variation == null))) return null;
  const dir = w.from === 'VRB' ? null : (w.from + (w.reference === 'M' ? (variation ?? 0) : 0) + 360) % 360;
  return { dir, speed: w.speedKt, gust: w.gustKt, variable:w.from === 'VRB', calm:w.speedKt === 0 };
}

export function fieldRows(data: FieldReport | null, arr: string[], dep: string[], known: string[], now: number) {
  const knownSet = new Set(known);
  const primary = [...new Set([...arr, ...dep])].filter(r => knownSet.has(r));
  const ends = [...primary, ...known.filter(r => !primary.includes(r)).sort()];
  return ends.map(runway => {
    const r = data?.rvr.find(r => r.runway === runway);
    const aids = data?.aids.find(a => a.runway === runway);
    const w = data?.winds.find(w => w.runways.includes(runway));
    return { runway, arrival: arr.includes(runway), departure: dep.includes(runway), selected: primary.includes(runway),
      aids: aids && visibleTime(aids.observedAt, now, AID_AGE) ? aids : null,
      aidsOld: !!aids && !visibleTime(aids.observedAt, now, AID_AGE),
      rvr: r && visibleTime(r.observedAt, now, RVR_AGE) ? r : null,
      wind: w && visibleTime(w.observedAt, now, WIND_AGE) ? w : null,
      rvrOld: !!r && !visibleTime(r.observedAt, now, RVR_AGE), windOld: !!w && !visibleTime(w.observedAt, now, WIND_AGE) };
  });
}

// A sensor is usable only for an end covered by the feed. Keep separate readings
// separate even if two stations happen to have the same wind or the same name.
export function arrivalWinds(
  arrivals: string[], rows: ReturnType<typeof fieldRows>, variation: number | null, metarTime: string | null,
) {
  const groups = new Map<FieldWind | null, string[]>();
  for (const runway of new Set(arrivals)) {
    const w = rows.find(row => row.runway === runway)?.wind;
    const source = w && trueWind(w, variation) &&
      (!metarTime || Date.parse(w.observedAt) >= Date.parse(metarTime)) ? w : null;
    const ends = groups.get(source) ?? [];
    ends.push(runway);
    groups.set(source, ends);
  }
  return Array.from(groups, ([wind, runways]) => ({ wind, runways }));
}

// Use the time entered in Zulu and the closest day, including a report entered just after midnight.
export function zuluInput(text: string, now: number, maxAge: number) {
  const hhmm = text.trim().toUpperCase().replace(/Z$/, '').replace(':','');
  if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(hhmm)) throw Error('time');
  const d = new Date(now);
  d.setUTCHours(+hhmm.slice(0,2), +hhmm.slice(2), 0, 0);
  if (+d - now > 12 * 3600_000) d.setUTCDate(d.getUTCDate()-1);
  if (!visibleTime(d.toISOString(), now, maxAge)) throw Error('time');
  return d.toISOString();
}
