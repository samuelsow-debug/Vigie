// Airport diagram data in the browser (1.43): fetched once per airport from the server (OpenStreetMap via
// Overpass), kept a week in this browser, and the last copy kept if the source is busy.
import { useEffect, useState } from 'react';
import { admRadius, type AdmData } from '../shared/aerodrome';
import type { Airport } from './airports';

const TTL = 7 * 24 * 3600_000;
const keyOf = (icao: string) => `vigie.adm.v1.${icao}`;
type Stored = { t: number; d: AdmData };
const mem = new Map<string, AdmData>();
const inflight = new Map<string, Promise<AdmData>>();

function read(icao: string): Stored | null {
  try { const s = localStorage.getItem(keyOf(icao)); return s ? (JSON.parse(s) as Stored) : null; } catch { return null; }
}
function write(icao: string, d: AdmData) {
  try { localStorage.setItem(keyOf(icao), JSON.stringify({ t: Date.now(), d })); } catch { /* storage full or off: memory only */ }
}

/** The diagram of an airport: memory, then this browser (a week), then the server; an older copy if the server fails. */
export function loadAdm(ap: Airport, force = false): Promise<AdmData> {
  const icao = ap.icao;
  if (!force && mem.has(icao)) return Promise.resolve(mem.get(icao)!);
  const st = read(icao);
  if (!force && st && Date.now() - st.t < TTL && st.d.ways.length) { mem.set(icao, st.d); return Promise.resolve(st.d); }
  if (inflight.has(icao)) return inflight.get(icao)!;
  const q = new URLSearchParams({ kind: 'aerodrome', icao, lat: ap.lat.toFixed(5), lon: ap.lon.toFixed(5), r: String(Math.round(admRadius(ap))) });
  const p = fetch(`/api/airspace?${q}`).then(r => r.json()).then((d: AdmData) => {
    if (d.ways?.length) { mem.set(icao, d); write(icao, d); return d; }
    if (st?.d.ways.length) return { ...st.d, error: d.error ?? 'source unavailable', fetchedAt: st.d.fetchedAt };
    return { icao, fetchedAt: new Date().toISOString(), source: d.source ?? '', ways: [], error: d.error ?? 'no data' };
  }).catch(e => (st?.d.ways.length ? { ...st.d, error: String(e) } : { icao, fetchedAt: new Date().toISOString(), source: '', ways: [], error: String(e) }))
    .finally(() => inflight.delete(icao));
  inflight.set(icao, p);
  return p;
}

export function useAdm(ap: Airport | null, on: boolean): { state: 'idle' | 'loading' | 'ok' | 'empty'; d: AdmData | null; reload: () => void } {
  const [d, setD] = useState<AdmData | null>(() => (ap && mem.get(ap.icao)) || null);
  const [state, setState] = useState<'idle' | 'loading' | 'ok' | 'empty'>(d ? 'ok' : 'idle');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ap || !on) return;
    let gone = false;
    if (!mem.has(ap.icao) || tick) setState('loading');
    loadAdm(ap, tick > 0).then(x => { if (!gone) { setD(x); setState(x.ways.length ? 'ok' : 'empty'); } });
    return () => { gone = true; };
  }, [ap?.icao, on, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, d, reload: () => setTick(x => x + 1) };
}
