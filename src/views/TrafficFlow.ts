// Arrivals and departures on the live-traffic layer (1.46: both at once, coloured; one airport or all monitored).
// Confirmed sources only — an aircraft whose role is not known from them stays "other":
//  - arrivals: the FAA AADC arrival list Vigie already loads for every monitored airport (Demand page, GDP, ETA log;
//    every 5 min, 2 min on the Demand page), matched by callsign — no extra request, for one airport or all of them;
//  - departures (and arrivals where the FAA list does not cover the airport): one Flightradar24 query on request,
//    one airport at a time (paid credits; capped), matched by ICAO hex or callsign; the free adsb.lol feed then keeps
//    those aircraft moving. Answers already fetched this session are reused at no cost.
// Demonstration mode uses invented roles and asks nobody.
import { useCallback, useEffect, useState } from 'react';
import { getAirport } from '../airports';
import { useLive } from '../store';
import { aadcArrivals, boxAround, demoFlow, emptyFlowSet, mergeFlowSets, type FlowSet, type Fr24AirportResult } from '../../shared/traffic';

export const ALL_MONITORED = '*';
export interface FaaState { covered: boolean | null; notCovered: string[]; updated: string | null; fetchedAt: string | null; error?: string; loading: boolean }
export interface RoleSide { set: FlowSet | null; source: 'faa' | 'fr24' | 'demo' | null; fr24?: Fr24AirportResult & { loading?: boolean } }
export interface RolesState {
  arr: RoleSide & { faa?: FaaState };
  dep: RoleSide;
  askFr24: (dir: 'in' | 'out') => void;
}

type DemandFeed = { airports?: Record<string, { ok: boolean; covered: boolean | null; error?: string; fetchedAt?: string; data?: { updated?: string | null; buckets?: Array<{ flights?: Array<{ acid?: string; origin?: string }> }> } }> };
/** A Flightradar24 answer says what a flight is doing now: after this the aircraft may be back on another leg. */
export const FR24_ROLE_MS = 25 * 60_000;
const current = (r: Fr24AirportResult | undefined): r is Fr24AirportResult => !!r && r.fetchedAt != null && Date.now() - Date.parse(r.fetchedAt) < FR24_ROLE_MS;
const fr24Cache = new Map<string, Fr24AirportResult>();
const fromFr24 = (r: Fr24AirportResult): FlowSet => {
  const s = emptyFlowSet();
  for (const a of r.ac) { if (a.h) { s.hexes.add(a.h); s.airport!.set(a.h, r.ap); } if (a.c) { s.ids.add(a.c); s.airport!.set(a.c.toUpperCase(), r.ap); } }
  return s;
};
/** Departures (or arrivals) already fetched from Flightradar24 this session: one airport, or all of them. */
const cachedFr24 = (dir: 'in' | 'out', ap: string, monitored: string[] = []): { set: FlowSet; last: Fr24AirportResult } | null => {
  const rs = ap === ALL_MONITORED ? [...fr24Cache.entries()].filter(([k, r]) => k.startsWith(`${dir}:`) && monitored.includes(r.ap)).map(([, r]) => r).filter(current) : [fr24Cache.get(`${dir}:${ap}`)].filter(current);
  if (!rs.length) return null;
  return { set: mergeFlowSets(rs.map(r => ({ ap: r.ap, set: fromFr24(r) }))), last: rs[rs.length - 1] };
};

/**
 * on: the traffic layer is on (arrivals are read then, so they can be coloured even when everything is shown);
 * ap: one airport, or ALL_MONITORED with the list of monitored airports.
 */
export function useRoles(on: boolean, ap: string, monitored: string[], demo: boolean): RolesState {
  const [arr, setArr] = useState<RolesState['arr']>({ set: null, source: null });
  const [dep, setDep] = useState<RoleSide>({ set: null, source: null });
  const ids = ap === ALL_MONITORED ? monitored : [ap];
  const idsKey = ids.join(',');

  const feed = useLive(s => s.feeds.demand);
  useEffect(() => {
    if (!on) { setArr({ set: null, source: null }); setDep({ set: null, source: null }); return; }
    if (demo) {
      setArr({ set: mergeFlowSets(ids.map(a => ({ ap: a, set: demoFlow(a, 'arr') }))), source: 'demo' });
      setDep({ set: mergeFlowSets(ids.map(a => ({ ap: a, set: demoFlow(a, 'dep') }))), source: 'demo' });
      return;
    }
    const d = cachedFr24('out', ap, ids);
    setDep(d ? { set: d.set, source: 'fr24', fr24: d.last } : { set: null, source: null });
  }, [on, ap, idsKey, demo]); // eslint-disable-line react-hooks/exhaustive-deps

  // arrivals from the FAA list the app already holds (refreshed by the app; nothing asked here)
  useEffect(() => {
    if (!on || demo) return;
    const j = feed.data as DemandFeed | null;
    const okAps = ids.filter(a => j?.airports?.[a]?.ok && j.airports[a].data);
    const notCovered = ids.filter(a => j?.airports?.[a]?.covered === false);
    const errs = ids.map(a => j?.airports?.[a]?.error).filter((e): e is string => !!e && !notCovered.length);
    const first = okAps[0] ? j!.airports![okAps[0]] : undefined;
    const faa: FaaState = {
      covered: okAps.length ? true : ids.length && notCovered.length === ids.length ? false : null, notCovered,
      updated: first?.data?.updated ?? null, fetchedAt: first?.fetchedAt ?? null,
      error: okAps.length ? undefined : errs[0] ?? (j ? undefined : feed.error ?? undefined), loading: !j && feed.loading,
    };
    const faaSet = okAps.length ? mergeFlowSets(okAps.map(a => ({ ap: a, set: aadcArrivals(j!.airports![a].data) }))) : null;
    // where the FAA list does not cover the airport, arrivals already fetched from Flightradar24 (no cost)
    const fr = ap !== ALL_MONITORED && !faaSet ? cachedFr24('in', ap) : null;
    setArr(faaSet ? { set: faaSet, source: 'faa', faa } : fr ? { set: fr.set, source: 'fr24', fr24: fr.last, faa } : { set: null, source: null, faa });
  }, [on, demo, ap, idsKey, feed.data, feed.error, feed.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // roles from Flightradar24 end with their answer
  const depAt = dep.source === 'fr24' ? dep.fr24?.fetchedAt : null, arrAt = arr.source === 'fr24' ? arr.fr24?.fetchedAt : null;
  useEffect(() => {
    if (!depAt) return;
    const id = setTimeout(() => { const d = cachedFr24('out', ap, idsKey.split(',')); setDep(d ? { set: d.set, source: 'fr24', fr24: d.last } : { set: null, source: null }); }, Math.max(0, Date.parse(depAt) + FR24_ROLE_MS - Date.now()) + 500);
    return () => clearTimeout(id);
  }, [depAt, ap, idsKey]);
  useEffect(() => {
    if (!arrAt) return;
    const id = setTimeout(() => setArr(s => ({ set: null, source: null, faa: s.faa })), Math.max(0, Date.parse(arrAt) + FR24_ROLE_MS - Date.now()) + 500);
    return () => clearTimeout(id);
  }, [arrAt]);

  /** one Flightradar24 query for one airport, on request */
  const askFr24 = useCallback(async (dir: 'in' | 'out') => {
    const a = getAirport(ap);
    if (demo || !a || ap === ALL_MONITORED) return;
    const setSide = (f: (s: RoleSide) => RoleSide) => (dir === 'out' ? setDep(f) : setArr(s => ({ ...s, ...f(s) })));
    const blank: Fr24AirportResult = { configured: true, ap, dir, ac: [], fetchedAt: null, credits: 0, cached: false, capped: false, limit: 0, error: null };
    setSide((s: RoleSide) => ({ ...s, fr24: { ...(s.fr24 ?? blank), loading: true } }));
    let r: Fr24AirportResult;
    try {
      const res = await fetch(`/api/tracks?what=fr24ap&ap=${encodeURIComponent(ap)}&dir=${dir}&b=${boxAround(a.lat, a.lon)}`);
      r = res.ok ? await res.json() as Fr24AirportResult : { ...blank, error: `HTTP ${res.status}` };
    } catch (e) {
      r = { ...blank, error: e instanceof Error ? e.message : String(e) };
    }
    if (!r.error && r.configured) fr24Cache.set(`${dir}:${ap}`, r);
    setSide((prev: RoleSide) => ({ ...prev, fr24: r, ...(r.error || !r.configured ? {} : { set: fromFr24(r), source: 'fr24' as const }) }));
  }, [ap, demo]);

  return { arr, dep, askFr24 };
}

/** for tests */
export function _resetFlow(): void { fr24Cache.clear(); }
