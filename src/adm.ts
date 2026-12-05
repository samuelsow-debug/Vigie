// Airport diagram data in the browser (1.43): the default monitored airports come with a snapshot made when the
// app is built (public/adm, OpenStreetMap); others, and snapshots over 30 days old, are fetched from the server (OpenStreetMap
// via Overpass) and kept a week in this browser; the last copy is kept if the source is busy.
import { useEffect, useState } from 'react';
import { admRadius, type AdmData } from '../shared/aerodrome';
import type { Airport } from './airports';

const TTL = 7 * 24 * 3600_000;
const SNAP_MAX_DAYS = 30;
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

/** Snapshots made at build time (public/adm/index.json: ICAO → OpenStreetMap date); none in development. */
let index: Promise<Record<string, string>> | null = null;
const snapIndex = () => (index ??= fetch('/adm/index.json')
  .then(r => (r.ok ? r.json() : {}))
  .then((j: unknown) => (j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, string>) : {}))
  .catch(() => ({} as Record<string, string>)));

/** Build-time OpenStreetMap snapshot of a monitored airport (public/adm), or null. */
async function snapshot(icao: string): Promise<AdmData | null> {
  if (!(await snapIndex())[icao]) return null;
  try {
    const r = await fetch(`/adm/${icao}.json`);
    if (!r.ok) return null;
    const d = (await r.json()) as AdmData;
    return d.ways?.length ? d : null;
  } catch { return null; }
}
const ageDays = (d: AdmData) => (Date.now() - Date.parse(d.fetchedAt)) / 86400_000;
const newest = (...ds: Array<AdmData | null | undefined>) => ds.filter((d): d is AdmData => !!d?.ways.length).sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt))[0] ?? null;

/**
 * The diagram of an airport: memory, then this browser (a week), then the build-time snapshot for the
 * monitored airports (used while under 30 days old), then the server (OpenStreetMap through Overpass, which is
 * often busy); if the server fails, the newest copy at hand, marked with the error.
 */
export function loadAdm(ap: Airport, force = false): Promise<AdmData> {
  const icao = ap.icao;
  if (!force && mem.has(icao)) return Promise.resolve(mem.get(icao)!);
  const st = read(icao);
  if (!force && st && Date.now() - st.t < TTL && st.d.ways.length) { mem.set(icao, st.d); return Promise.resolve(st.d); }
  if (inflight.has(icao)) return inflight.get(icao)!;
  const p = (async (): Promise<AdmData> => {
    const snap = await snapshot(icao);
    if (!force && snap && ageDays(snap) < SNAP_MAX_DAYS) {
      const d = newest(snap, st?.d)!;
      mem.set(icao, d);
      return d;
    }
    const q = new URLSearchParams({ kind: 'aerodrome', icao, lat: ap.lat.toFixed(5), lon: ap.lon.toFixed(5), r: String(Math.round(admRadius(ap))) });
    let err = 'no data', src = '';
    try {
      const d = (await (await fetch(`/api/airspace?${q}`)).json()) as AdmData;
      if (d.ways?.length) { mem.set(icao, d); write(icao, d); return d; }
      err = d.error ?? err; src = d.source ?? '';
    } catch (e) { err = String(e); }
    const old = newest(st?.d, snap);
    if (old) { mem.set(icao, old); return { ...old, error: err }; }
    return { icao, fetchedAt: new Date().toISOString(), source: src, ways: [], error: err };
  })().finally(() => inflight.delete(icao));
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
