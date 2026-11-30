// Per-airport view model: joins weather, the selected arrival ATIS, runway geometry and NOTAMs.
import { useEffect, useMemo, useState } from 'react';
import { arrivalRunways, departureRunways } from '../shared/atis';
import { isActiveAt } from '../shared/notam';
import { ageMinutes } from '../shared/tz';
import type { AtisBulletin, Metar, Notam, RscReport, Taf } from '../shared/types';
import { hasTailwind, maxCross, runwayWind, type RunwayWind } from '../shared/wind';
import { allEnds, findEnd, getAirport, type Airport } from './airports';
import { selectionFor, type AtisFeed, type NotamFeed } from './api';
import { activeAirports, useLive, usePersist, type Alert } from './store';

export interface StationWxView {
  metar: Metar | null; metarSource: string | null; taf: Taf | null; tafSource: string | null;
  recent: Array<{ raw: string; time: string; source: string }>; alternates: Array<{ kind: string; source: string; raw: string; time: string }>; errors: string[];
}

export type Attention = { code: 'IFR' | 'LIFR' | 'XW' | 'TW' | 'CLSD' | 'CFG' | 'STALE' | 'NOATIS' | 'CAT23' | 'TS' | 'FZ' | 'NOTAM' | 'DATA'; level: 'info' | 'warn' | 'crit'; detail?: string };

export interface AirportView {
  icao: string;
  ap: Airport | null;
  tz: string;
  wx: StationWxView | null;
  metar: Metar | null;
  metarAge: number | null;
  metarStale: boolean;
  taf: Taf | null;
  tafExpired: boolean;
  atis: AtisBulletin | null;
  atisReason: string;
  atisConsidered: ReturnType<typeof selectionFor>['considered'];
  atisAge: number | null;
  atisStale: boolean;
  arr: string[];
  dep: string[];
  inUse: string[];
  rsc: RscReport[];
  winds: RunwayWind[];
  windsInUse: boolean;
  worstXw: RunwayWind | null;
  tail: RunwayWind[];
  closuresNow: Notam[];
  nextClosure: { n: Notam; start: string; end: string | null } | null;
  restrictions: number;
  attention: Attention[];
  unknownRunways: string[];
  alerts: Alert[];
  atisErrors: Record<string, string>;
  atisNotes: Record<string, string>;
}

export function buildAirportView(icao: string, opts: {
  wx: Record<string, StationWxView> | null; atis: AtisFeed | null; notam: NotamFeed | null; alerts: Alert[];
  staleMetarMin: number; staleAtisMin: number; now: number;
}): AirportView {
  const ap = getAirport(icao);
  const tz = ap?.tz ?? 'UTC';
  const wx = opts.wx?.[icao] ?? null;
  const metar = wx?.metar ?? null;
  const metarAge = ageMinutes(metar?.time, opts.now);
  const metarStale = metarAge == null || metarAge > opts.staleMetarMin;
  const taf = wx?.taf ?? null;
  const tafExpired = Boolean(taf && Date.parse(taf.validTo) <= opts.now);
  const sel = selectionFor(icao, opts.atis);
  const atis = sel.selected;
  const atisAge = ageMinutes(atis?.broadcastTime, opts.now);
  const atisStale = atis == null || atisAge == null || atisAge > opts.staleAtisMin;
  const arr = atis ? arrivalRunways(atis) : [];
  const dep = atis ? departureRunways(atis) : [];
  const inUse = [...new Set([...arr, ...dep])];
  // Sanity check against the runway database: a runway that does not exist here signals bad or misattributed data.
  const unknownRunways = ap ? inUse.filter(r => !findEnd(ap, r)) : [];
  const rsc = opts.notam?.rsc?.[icao] ?? [];

  // Wind components: in-use runways when known, otherwise every runway end (clearly labelled as such).
  const ends = inUse.length ? inUse.map(r => ({ id: r, f: findEnd(ap, r) })) : allEnds(ap).map(e => ({ id: e.end.id, f: e }));
  const winds = ends.map(e => runwayWind(metar?.wind ?? null, e.id, e.f?.end.hdgTrue ?? null));
  const worstXw = maxCross(winds.filter(w => w.uncertainty !== 'no-geometry' && w.uncertainty !== 'missing'));
  const tail = winds.filter(hasTailwind);

  const notams = (opts.notam?.notams ?? []).filter(n => n.locations.includes(icao) && n.relation === 'AD');
  const closures = notams.filter(n => n.category === 'RWY_CLOSURE');
  const closuresNow = closures.filter(n => isActiveAt(n, opts.now));
  let nextClosure: AirportView['nextClosure'] = null;
  for (const n of closures) for (const iv of n.intervals) {
    if (Date.parse(iv.start) > opts.now && (!nextClosure || iv.start < nextClosure.start)) nextClosure = { n, start: iv.start, end: iv.end };
  }
  const restrictions = notams.filter(n => ['RWY', 'TWY', 'NAV'].includes(n.category) && isActiveAt(n, opts.now)).length;

  const alerts = opts.alerts.filter(a => a.icao === icao);
  const attention: Attention[] = [];
  const cat = metar?.cat.cat;
  if (cat === 'LIFR') attention.push({ code: 'LIFR', level: 'crit' });
  else if (cat === 'IFR') attention.push({ code: 'IFR', level: 'warn' });
  if (atis?.cat23.reported) attention.push({ code: 'CAT23', level: 'crit' });
  if (closuresNow.length) attention.push({ code: 'CLSD', level: 'warn', detail: closuresNow.flatMap(n => n.subjects.filter(s => s.startsWith('RWY'))).join(', ') });
  if (alerts.some(a => a.kind === 'config')) attention.push({ code: 'CFG', level: 'warn' });
  if (alerts.some(a => a.kind.startsWith('notam'))) attention.push({ code: 'NOTAM', level: 'warn' });
  if (metar && (metar.wx.some(w => /TS/.test(w)) || metar.clouds.some(c => c.type === 'CB'))) attention.push({ code: 'TS', level: 'warn' });
  if (metar && metar.wx.some(w => /FZ|PL/.test(w))) attention.push({ code: 'FZ', level: 'warn' });
  // Crosswind/tailwind values are shown in their own column; no attention threshold is applied
  // until a sourced, applicable criterion (e.g. ATFM Policy Manual) is configured.
  if (metarStale || (atis && atisStale)) attention.push({ code: 'STALE', level: 'warn' });
  if (unknownRunways.length) attention.push({ code: 'DATA', level: 'crit', detail: unknownRunways.join(' ') });
  return {
    icao, ap, tz, wx, metar, metarAge, metarStale, taf, tafExpired, atis, atisReason: sel.reason, atisConsidered: sel.considered, atisAge, atisStale,
    arr, dep, inUse, unknownRunways, rsc, winds, windsInUse: inUse.length > 0, worstXw, tail, closuresNow, nextClosure, restrictions, attention, alerts,
    atisErrors: opts.atis?.stations[icao]?.errors ?? {}, atisNotes: opts.atis?.stations[icao]?.notes ?? {},
  };
}

/** Ticks every 30 s so ages and "now" markers stay current without refetching. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(id); }, [intervalMs]);
  return now;
}

export function useAirportViews(): AirportView[] {
  const wx = useLive(s => s.feeds.wx.data) as { stations: Record<string, StationWxView> } | null;
  const atis = useLive(s => s.feeds.atis.data) as AtisFeed | null;
  const notam = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const alerts = usePersist(s => s.alerts);
  const manual = usePersist(s => s.manualAtis);
  const prefs = usePersist(s => s.prefs);
  const now = useNow();
  return useMemo(
    () => activeAirports(prefs).map(icao => buildAirportView(icao, { wx: wx?.stations ?? null, atis, notam, alerts, staleMetarMin: prefs.staleMetarMin, staleAtisMin: prefs.staleAtisMin, now })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wx, atis, notam, alerts, manual, prefs.airports, prefs.paused, prefs.staleMetarMin, prefs.staleAtisMin, prefs.atisSources, prefs.atisOrder, now],
  );
}
