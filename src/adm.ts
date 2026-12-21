// Airport diagram data in the browser (1.43; 1.57: the fuller diagrams): the default monitored airports come with
// a snapshot made when the app is built (public/adm2, OpenStreetMap); others, and snapshots over 30 days old, are
// fetched from the server (OpenStreetMap via Overpass) and kept a week in this browser (IndexedDB: a large airport
// is several hundred kB); the last copy is kept if the source is busy.
// 1.58: where an airport has been checked against NAV CANADA's taxi chart, its corrections (taxiways OpenStreetMap
// lacks, names it has differently) come from the server behind the passcode and are laid over the extract here, for
// the diagram and the map alike. They are not kept in this browser.
import { del, get, set } from 'idb-keyval';
import { useEffect, useRef, useState } from 'react';
import { applyAdmFix, parseAdmFixes, type AdmFix } from '../shared/admFix';
import { ADM_V, admRadius, validAdm as valid, type AdmData } from '../shared/aerodrome';
import type { Airport } from './airports';

const TTL = 7 * 24 * 3600_000;
const SNAP_MAX_DAYS = 30;
const keyOf = (icao: string) => `vigie.adm.v2.${icao}`;
/** where the versions before 1.57 kept their lighter copy (localStorage): the last resort, removed once replaced */
const oldKeyOf = (icao: string) => `vigie.adm.v1.${icao}`;
type Stored = { t: number; d: AdmData };
const mem = new Map<string, AdmData>();
const inflight = new Map<string, Promise<AdmData>>();

async function read(icao: string): Promise<Stored | null> {
  try { const entry = await get<Stored>(keyOf(icao)); return valid(entry?.d, icao) ? entry! : null; } catch { return null; }
}
function write(icao: string, d: AdmData) {
  set(keyOf(icao), { t: Date.now(), d }).then(() => { try { localStorage.removeItem(oldKeyOf(icao)); } catch { /* no storage */ } }, () => { /* storage full or off: memory only */ });
}
function readOld(icao: string): AdmData | null {
  try { const s = localStorage.getItem(oldKeyOf(icao)); const d = s ? (JSON.parse(s) as Stored).d : undefined; return valid(d, icao) ? d! : null; } catch { return null; }
}
/** Forget the copy kept in this browser (tests, and a copy that turns out unusable). */
export const forgetAdm = (icao: string) => { mem.delete(icao); shown.delete(icao); return del(keyOf(icao)).catch(() => undefined); };

/**
 * Corrections to the diagrams, per airport: asked once a visit. If the server cannot be reached, or cannot read them,
 * the answer is not kept: they are asked for again with the next diagram, so that a passing failure does not leave a
 * whole visit with taxiways missing; until then the diagrams say that the corrections could not be loaded.
 */
type Fixes = { ok: boolean; by: Record<string, AdmFix> };
let fixes: Promise<Fixes> | null = null;
export const loadAdmFixes = (): Promise<Fixes> => (fixes ??= fetch('/api/tiers?what=admfix')
  .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((j: { configured?: boolean; airports?: unknown; error?: string } | null): Fixes => {
    if (!j || j.error) throw new Error(j?.error ?? 'no answer');
    return { ok: true, by: j.configured ? parseAdmFixes(j.airports) : {} };
  })
  .catch((): Fixes => { fixes = null; return { ok: false, by: {} }; }));
/** What was last handed out for an airport: its extract with the corrections laid over. */
const shown = new Map<string, AdmData>();
async function withFix(d: AdmData): Promise<AdmData> {
  const f = await loadAdmFixes();
  const laid = applyAdmFix(d, f.by[d.icao]);
  const out = f.ok ? laid : { ...laid, fixError: true };
  if (out.ways.length) shown.set(d.icao, out);
  return out;
}

/** Snapshots made at build time (public/adm2/index.json: ICAO → OpenStreetMap date); none in development. */
let index: Promise<Record<string, string>> | null = null;
const snapIndex = () => (index ??= fetch('/adm2/index.json')
  .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((j: unknown) => (j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, string>) : {}))
  .catch(() => { index = null; return {} as Record<string, string>; }));

/** Build-time OpenStreetMap snapshot of a monitored airport (public/adm2), or null. */
async function snapshot(icao: string): Promise<AdmData | null> {
  if (!(await snapIndex())[icao]) return null;
  try {
    const r = await fetch(`/adm2/${icao}.json`);
    if (!r.ok) return null;
    const d = (await r.json()) as AdmData;
    return valid(d, icao) ? d : null;
  } catch { return null; }
}
const ageDays = (d: AdmData) => (Date.now() - Date.parse(d.fetchedAt)) / 86400_000;
const newest = (...ds: Array<AdmData | null | undefined>) => ds.filter((d): d is AdmData => !!d?.ways.length).sort((a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt))[0] ?? null;

/** Asks the app server (OpenStreetMap through Overpass, often busy); fresh: past the copies kept on the way. */
async function fromServer(ap: Airport, fresh: boolean): Promise<{ d?: AdmData; err: string; src: string }> {
  const q = new URLSearchParams({ kind: 'aerodrome', v: '2', icao: ap.icao, lat: ap.lat.toFixed(5), lon: ap.lon.toFixed(5), r: String(Math.round(admRadius(ap))) });
  // asked for by the user ("Refresh from OpenStreetMap"): OpenStreetMap is asked again, once an hour at most
  if (fresh) q.set('fresh', String(Math.floor(Date.now() / 3600_000)));
  try {
    const response = await fetch(`/api/airspace?${q}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const d = await response.json() as AdmData & { stale?: boolean };
    return valid(d, ap.icao) ? { d, err: d.stale || ageDays(d) >= SNAP_MAX_DAYS ? 'stale' : '', src: d.source } : { err: d.error ?? 'no data', src: d.source ?? '' };
  } catch (e) { return { err: String(e), src: '' }; }
}

/** Told when a fuller copy replaces the one a diagram is showing. */
const watchers = new Map<string, Set<(d: AdmData) => void>>();
export function onAdm(icao: string, fn: (d: AdmData) => void): () => void {
  (watchers.get(icao) ?? watchers.set(icao, new Set()).get(icao)!).add(fn);
  return () => { watchers.get(icao)?.delete(fn); };
}
/** A build-time copy of the earlier, lighter form is shown at once; the fuller one is asked for behind it, once a visit. */
const upgrading = new Set<string>();
function upgrade(ap: Airport) {
  if (upgrading.has(ap.icao)) return;
  upgrading.add(ap.icao);
  void fromServer(ap, false).then(({ d, err }) => { if (d && !err && newest(d, mem.get(ap.icao)) === d) { mem.set(ap.icao, d); write(ap.icao, d); void withFix(d).then(x => watchers.get(ap.icao)?.forEach(fn => fn(x))); } });
}

/**
 * The diagram of an airport: memory, then this browser (a week), then the build-time snapshot for the
 * monitored airports (used while under 30 days old), then the server (OpenStreetMap through Overpass, which is
 * often busy); if the server fails, the newest copy at hand, marked with the error. force: straight to the
 * server, which asks OpenStreetMap again. The corrections of the airport, if any, are laid over what comes back.
 */
export const loadAdm = (ap: Airport, force = false): Promise<AdmData> => loadRaw(ap, force).then(withFix);
function loadRaw(ap: Airport, force: boolean): Promise<AdmData> {
  const icao = ap.icao;
  const last = mem.get(icao);
  if (!force && last && !last.error && ageDays(last) < 7) return Promise.resolve(last);
  if (inflight.has(icao)) return inflight.get(icao)!;
  const p = (async (): Promise<AdmData> => {
    const st = await read(icao);
    if (!force && !last?.error && st && Date.now() - st.t < TTL && ageDays(st.d) < 7) { mem.set(icao, st.d); return st.d; }
    const snap = await snapshot(icao);
    if (!force && snap && ageDays(snap) < SNAP_MAX_DAYS) {
      const d = newest(last, snap, st?.d)!;
      mem.set(icao, d);
      if (d.v !== ADM_V) upgrade(ap);
      return d;
    }
    const got = await fromServer(ap, force);
    const best = newest(got.d, last, st?.d, snap);
    if (got.d && !got.err && best === got.d) { mem.set(icao, got.d); write(icao, got.d); return got.d; }
    const old = best ?? readOld(icao);
    if (old) { const fallback = { ...old, error: got.err || 'older data' }; mem.set(icao, fallback); return fallback; }
    return { icao, fetchedAt: new Date().toISOString(), source: got.src, ways: [], error: got.err };
  })().finally(() => inflight.delete(icao));
  inflight.set(icao, p);
  return p;
}

export function useAdm(ap: Airport | null, on: boolean): { state: 'idle' | 'loading' | 'ok' | 'empty'; d: AdmData | null; reload: () => void } {
  const [d, setD] = useState<AdmData | null>(() => (ap && shown.get(ap.icao)) || null);
  const [state, setState] = useState<'idle' | 'loading' | 'ok' | 'empty'>(d ? 'ok' : 'idle');
  const [tick, setTick] = useState(0);
  const handled = useRef(0);
  useEffect(() => {
    if (!ap || !on) return;
    let gone = false;
    const force = tick !== handled.current;
    handled.current = tick;
    if (!shown.has(ap.icao) || force) setState('loading');
    loadAdm(ap, force).then(x => {
      if (gone) return;
      // a fuller copy may have arrived while the corrections were being fetched: the latest one handed out wins
      const y = (x.ways.length && !x.error && shown.get(ap.icao)) || x;
      setD(y); setState(y.ways.length ? 'ok' : 'empty');
    });
    return () => { gone = true; };
  }, [ap?.icao, on, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // a fuller copy arriving behind an earlier one takes its place
  useEffect(() => (ap && on ? onAdm(ap.icao, x => { setD(x); setState('ok'); }) : undefined), [ap?.icao, on]); // eslint-disable-line react-hooks/exhaustive-deps
  if (d && d.icao !== ap?.icao) return { state: on && ap ? 'loading' : 'idle', d: null, reload: () => setTick(x => x + 1) };
  return { state, d, reload: () => setTick(x => x + 1) };
}
