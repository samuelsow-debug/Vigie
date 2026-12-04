// Arrivals / departures of one airport on the live-traffic layer.
// Arrivals: the FAA AADC arrival list Vigie already loads for the Demand page (free), matched by callsign, refreshed
// every 3 minutes. Departures: one Flightradar24 query on request (paid credits; capped), matched by ICAO hex or
// callsign; the free adsb.lol feed then keeps those aircraft moving. Where the FAA list does not cover the airport,
// arrivals can also come from Flightradar24 on request. Demonstration mode uses invented roles and asks nobody.
import { useCallback, useEffect, useState } from 'react';
import { getAirport } from '../airports';
import { aadcArrivals, boxAround, demoFlow, emptyFlowSet, type Flow, type FlowSet, type Fr24AirportResult } from '../../shared/traffic';

export interface FlowState {
  /** the set to filter with; null while unknown */
  set: FlowSet | null;
  source: 'faa' | 'fr24' | 'demo' | null;
  /** FAA list: whether the airport is covered, and its update time */
  faa?: { covered: boolean | null; updated: string | null; fetchedAt: string | null; error?: string; loading: boolean };
  /** last Flightradar24 answer for this airport and direction */
  fr24?: Fr24AirportResult & { loading?: boolean };
}

const AADC_EVERY_MS = 3 * 60_000;
const fr24Cache = new Map<string, Fr24AirportResult>();

export function useFlow(on: boolean, flow: Flow, ap: string, demo: boolean): FlowState & { askFr24: () => void } {
  const [st, setSt] = useState<FlowState>({ set: null, source: null });
  const dir: 'in' | 'out' = flow === 'dep' ? 'out' : 'in';
  const ck = `${dir}:${ap}`;

  // FAA arrival list (arrivals only)
  useEffect(() => {
    if (!on || flow === 'all') { setSt({ set: null, source: null }); return; }
    if (demo) { setSt({ set: demoFlow(ap, flow), source: 'demo' }); return; }
    const prior = fr24Cache.get(ck);
    const fromFr24 = (r: Fr24AirportResult): FlowSet => { const s = emptyFlowSet(); for (const a of r.ac) { if (a.h) s.hexes.add(a.h); if (a.c) s.ids.add(a.c); } return s; };
    if (flow === 'dep') { setSt(prior ? { set: fromFr24(prior), source: 'fr24', fr24: prior } : { set: null, source: null }); return; }
    let stop = false, timer: number | undefined;
    const tick = async () => {
      setSt(s => ({ ...s, faa: { ...(s.faa ?? { covered: null, updated: null, fetchedAt: null }), loading: true } }));
      try {
        const r = await fetch(`/api/demand?ids=${encodeURIComponent(ap)}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json() as { airports?: Record<string, { ok: boolean; covered: boolean | null; error?: string; fetchedAt?: string; data?: { updated?: string | null; buckets?: [] } }> };
        if (stop) return;
        const a = j.airports?.[ap];
        if (a?.ok && a.data) {
          setSt({ set: aadcArrivals(a.data), source: 'faa', faa: { covered: true, updated: a.data.updated ?? null, fetchedAt: a.fetchedAt ?? null, loading: false } });
        } else {
          const p = fr24Cache.get(ck);
          setSt({ set: p ? fromFr24(p) : null, source: p ? 'fr24' : null, fr24: p, faa: { covered: a?.covered ?? null, updated: null, fetchedAt: null, error: a?.error, loading: false } });
        }
      } catch (e) {
        if (!stop) setSt(s => ({ ...s, faa: { covered: null, updated: null, fetchedAt: null, error: e instanceof Error ? e.message : String(e), loading: false } }));
      }
      if (!stop) timer = window.setTimeout(tick, AADC_EVERY_MS);
    };
    tick();
    return () => { stop = true; window.clearTimeout(timer); };
  }, [on, flow, ap, demo]); // eslint-disable-line react-hooks/exhaustive-deps

  const askFr24 = useCallback(async () => {
    const a = getAirport(ap);
    if (demo || !a || flow === 'all') return;
    setSt(s => ({ ...s, fr24: { ...(s.fr24 ?? { configured: true, ap, dir, ac: [], fetchedAt: null, credits: 0, cached: false, capped: false, limit: 0, error: null }), loading: true } }));
    let r: Fr24AirportResult;
    try {
      const res = await fetch(`/api/tracks?what=fr24ap&ap=${encodeURIComponent(ap)}&dir=${dir}&b=${boxAround(a.lat, a.lon)}`);
      r = res.ok ? await res.json() as Fr24AirportResult : { configured: true, ap, dir, ac: [], fetchedAt: null, credits: 0, cached: false, capped: false, limit: 0, error: `HTTP ${res.status}` };
    } catch (e) {
      r = { configured: true, ap, dir, ac: [], fetchedAt: null, credits: 0, cached: false, capped: false, limit: 0, error: e instanceof Error ? e.message : String(e) };
    }
    if (!r.error && r.configured) fr24Cache.set(ck, r);
    const s = emptyFlowSet();
    for (const x of r.ac) { if (x.h) s.hexes.add(x.h); if (x.c) s.ids.add(x.c); }
    setSt(prev => ({ ...prev, fr24: r, ...(r.error || !r.configured ? {} : { set: s, source: 'fr24' as const }) }));
  }, [ap, dir, demo, flow, ck]);

  return { ...st, askFr24 };
}

/** for tests */
export function _resetFlow(): void { fr24Cache.clear(); }
