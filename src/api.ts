// Data access: polling scheduler, request de-duplication, failure handling, and change detection.
import { useEffect, useRef } from 'react';
import { configSignature, parseAtis, selectArrivalBulletin, arrivalRunways, departureRunways } from '../shared/atis';
import { notamSignature } from '../shared/notam';
import { procNotams, procSummary } from '../shared/procNotam';
import { loadCapIls } from './ils';
import type { AtisBulletin, Notam } from '../shared/types';
import { activeAirports, demandAirports, HUBS, useLive, usePersist, type Alert, type FeedKey } from './store';
import { demoFeed } from './fixtures';
import { carryOver, sourcesDown, SOURCES_DOWN, type SiteStatus } from './feedHealth';
import { recordReading } from './etaStore';
import type { DemandAirport } from '../shared/aadc';

const inflight = new Map<string, Promise<unknown>>();

async function getJson<T>(path: string): Promise<T> {
  let p = inflight.get(path) as Promise<T> | undefined;
  if (p) return p;
  p = (async () => {
    const res = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
    if (res.status === 401) { useLive.getState().setUi({ authRequired: true }); throw new Error('authentication required'); }
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}: non-JSON response`); }
    if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
    return body as T;
  })();
  inflight.set(path, p);
  try { return await p; } finally { inflight.delete(path); }
}

async function load(key: FeedKey, path: string, demoArgs?: unknown) {
  const { setFeed } = useLive.getState();
  const demo = usePersist.getState().prefs.demo;
  setFeed(key, { loading: true, lastAttempt: Date.now() });
  try {
    const raw = demo ? await demoFeed(key, demoArgs) : await getJson(path);
    // the mode changed while this was loading: the answer belongs to the other mode and is not shown
    if (usePersist.getState().prefs.demo !== demo) { setFeed(key, { loading: false }); return null; }
    // Keep panels stable: replace data in one step, keep previous data on failure. A feed that answers while the
    // sources behind it failed is a failure too (src/feedHealth.ts): what could not be refreshed keeps the last
    // data received, and the refresh is reported as failed.
    const data = demo ? raw : carryOver(key, useLive.getState().feeds[key].data, raw);
    if (!demo && sourcesDown(key, raw)) setFeed(key, { data, error: SOURCES_DOWN, loading: false });
    else setFeed(key, { data, error: null, lastOk: Date.now(), loading: false });
    return data;
  } catch (e) {
    if (usePersist.getState().prefs.demo !== demo) { setFeed(key, { loading: false }); return null; }
    setFeed(key, { error: e instanceof Error ? e.message : String(e), loading: false });
    return null;
  }
}

export function atisSourcesParam() {
  const s = usePersist.getState().prefs.atisSources;
  return (['aeroview', 'arinc', 'custom', 'atisguru'] as const).filter(k => s[k]).join(',');
}

export async function refreshAll(force = false) {
  const { prefs } = usePersist.getState();
  const list = activeAirports(prefs);
  const ids = list.join(',');
  if (!ids) return;
  const f = force ? '&fresh=1' : '';
  const [, atis, notam] = await Promise.all([
    load('wx', `/api/wx?ids=${ids}${f}`, { ids: list }),
    load('atis', `/api/atis?ids=${ids}&src=${atisSourcesParam()}${f}`, { ids: list }),
    load('notam', `/api/notam?ids=${ids}${f}`, { ids: list }),
  ]);
  if (atis) detectConfigChanges();
  if (notam) { detectNotamChanges(notam as NotamFeed); detectProcChanges(notam as NotamFeed); }
  void detectCycle();
}

export async function refreshOutlook(force = false) {
  const ids = HUBS.join(',');
  await load('outlook', `/api/outlook?ids=${ids}${force ? '&fresh=1' : ''}`, { ids: HUBS });
}

export async function refreshDemand(force = false) {
  // the monitored airports (map, GDP tabs, ETA log) and the Demand page's own graphs
  const prefs = usePersist.getState().prefs;
  const list = [...new Set([...activeAirports(prefs), ...demandAirports(prefs)])];
  if (!list.length) return;
  const feed = await load('demand', `/api/demand?ids=${list.join(',')}${force ? '&fresh=1' : ''}`, { ids: list }) as { airports?: Record<string, { ok: boolean; data?: DemandAirport; fetchedAt?: string }> } | null;
  // live readings feed the ETA log used to measure program delays (demo data never does)
  if (feed?.airports && !usePersist.getState().prefs.demo) {
    for (const [icao, e] of Object.entries(feed.airports)) if (e.ok && e.data) await recordReading(icao, e.data, e.fetchedAt ? Date.parse(e.fetchedAt) : Date.now());
  }
}

export async function loadHealth() {
  if (usePersist.getState().prefs.demo) return;
  await load('health', '/api/health');
}

/** Polls while the page is visible; pauses in background tabs and catches up on return. */
export function useLiveData() {
  const airports = usePersist(s => activeAirports(s.prefs).join(','));
  const refreshSec = usePersist(s => s.prefs.refreshSec);
  const demo = usePersist(s => s.prefs.demo);
  const srcKey = usePersist(s => JSON.stringify(s.prefs.atisSources));
  const view = usePersist(s => s.prefs.view);
  const demandKey = usePersist(s => demandAirports(s.prefs).join(','));
  // Demonstration and live data never mix. When the mode changes, everything received in the other mode is dropped
  // before anything is loaded (a failed live refresh would otherwise leave demonstration data on screen as if it
  // were live), and so are the alerts and the baselines changes are detected against.
  const mode = useRef(demo);
  useEffect(() => {
    usePersist.getState().startTracking(demo ? 'demo' : 'live');
    if (mode.current !== demo) { mode.current = demo; useLive.getState().resetFeeds(); }
  }, [demo]);
  useEffect(() => {
    refreshAll();
    loadHealth();
    if (!refreshSec) return;
    const tick = () => { if (!document.hidden) refreshAll(); };
    const id = window.setInterval(tick, refreshSec * 1000);
    const onVis = () => {
      if (document.hidden) return;
      const last = useLive.getState().feeds.wx.lastAttempt ?? 0;
      if (Date.now() - last > refreshSec * 1000) refreshAll();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [airports, refreshSec, demo, srcKey]);
  // AADC: every 2 min on the Demand page; every 5 min elsewhere, even in a background tab, so the ETA log
  // (used to measure program delays) keeps up while Vigie stays open.
  useEffect(() => {
    const onDemand = view === 'demand';
    const last = useLive.getState().feeds.demand.lastOk ?? 0;
    if (Date.now() - last > (onDemand ? 90_000 : 240_000)) refreshDemand();
    const every = onDemand ? Math.max(120, refreshSec || 120) * 1000 : 300_000;
    const id = window.setInterval(() => refreshDemand(), every);
    return () => window.clearInterval(id);
  }, [view, demo, airports, demandKey, refreshSec]);
  useEffect(() => {
    if (view !== 'outlook') return;
    const last = useLive.getState().feeds.outlook.lastOk ?? 0;
    if (Date.now() - last > 10 * 60_000) refreshOutlook();
    const id = window.setInterval(() => { if (!document.hidden) refreshOutlook(); }, 15 * 60_000);
    return () => window.clearInterval(id);
  }, [view, demo]);
}

// ---------------------------------------------------------------- ATIS helpers

export interface AtisFeed {
  generatedAt: string;
  stations: Record<string, { bulletins: AtisBulletin[]; errors: Record<string, string>; notes: Record<string, string> }>;
  sources: Array<{ source: string; configured: boolean; requested: boolean }>;
}

/** All bulletins for an airport, including a manually pasted one when enabled. */
export function bulletinsFor(icao: string, feed: AtisFeed | null): AtisBulletin[] {
  const { prefs, manualAtis } = usePersist.getState();
  const list = (feed?.stations[icao]?.bulletins ?? []).filter(b => prefs.atisSources[b.source as keyof typeof prefs.atisSources] !== false);
  if (prefs.atisSources.manual) {
    const m = manualAtis.find(x => x.icao === icao);
    if (m) list.push(parseAtis(m.text, { station: icao, source: 'manual', retrievedAt: m.pastedAt }));
  }
  return list;
}

export function selectionFor(icao: string, feed: AtisFeed | null) {
  const { prefs } = usePersist.getState();
  return selectArrivalBulletin(bulletinsFor(icao, feed), { staleMin: prefs.staleAtisMin, sourceOrder: prefs.atisOrder });
}

export function detectConfigChanges() {
  const st = usePersist.getState();
  const feed = useLive.getState().feeds.atis.data as AtisFeed | null;
  const alerts: Alert[] = [];
  for (const icao of activeAirports(st.prefs)) {
    const sel = selectionFor(icao, feed).selected;
    if (!sel) continue;
    const sig = configSignature(sel);
    const prev = st.lastConfig[icao];
    const arr = arrivalRunways(sel), dep = departureRunways(sel);
    if (prev && prev.sig !== sig && sel.broadcastTime && (!prev.time || sel.broadcastTime >= prev.time)) {
      alerts.push({
        id: `config:${icao}:${sel.broadcastTime}:${sig}`, kind: 'config', icao, at: new Date().toISOString(), title: '',
        from: fmtCfg(prev.arr, prev.dep), to: fmtCfg(arr, dep), letter: sel.letter, broadcastTime: sel.broadcastTime,
      });
    }
    if (!prev || prev.sig !== sig) st.setLastConfig(icao, { sig, letter: sel.letter, time: sel.broadcastTime, arr, dep });
  }
  if (alerts.length) st.pushAlerts(alerts);
}
const fmtCfg = (a: string[], d: string[]) => `ARR ${a.join(' ') || '—'} / DEP ${d.join(' ') || '—'}`;

// ---------------------------------------------------------------- NOTAM change detection

export interface NotamFeed {
  generatedAt: string;
  notams: Notam[];
  removed: { expired: string[]; cancelled: string[]; replaced: Array<{ old: string; by: string }> };
  rsc: Record<string, import('../shared/types').RscReport[]>;
  perSite: Record<string, SiteStatus>;
  parseErrors: string[];
}

const RUNWAY_CATS = new Set(['RWY_CLOSURE', 'RWY']);

export function detectNotamChanges(feed: NotamFeed) {
  const st = usePersist.getState();
  const alerts: Alert[] = [];
  const now = new Date().toISOString();
  for (const icao of activeAirports(st.prefs)) {
    if (feed.perSite[icao] && !feed.perSite[icao].ok) continue; // failed refresh: never treat as removals
    const current = feed.notams.filter(n => RUNWAY_CATS.has(n.category) && (n.locations.includes(icao) || n.queriedFor === icao) && n.relation === 'AD');
    const map: Record<string, string> = Object.fromEntries(current.map(n => [n.id, notamSignature(n)]));
    const base = st.notamBaseline[icao];
    if (base) {
      for (const n of current) {
        const sig = map[n.id];
        const rep = feed.removed.replaced.find(r => r.by === n.id);
        if (!(n.id in base)) {
          if (rep && base[rep.old] != null) {
            if (base[rep.old] !== sig) alerts.push({ id: `notam-replaced:${n.id}`, kind: 'notam-replaced', icao, at: now, title: '', notamId: n.id, from: rep.old });
          } else alerts.push({ id: `notam-new:${n.id}`, kind: 'notam-new', icao, at: now, title: '', notamId: n.id });
        } else if (base[n.id] !== sig) alerts.push({ id: `notam-changed:${n.id}:${sig.length}`, kind: 'notam-changed', icao, at: now, title: '', notamId: n.id });
      }
      for (const oldId of Object.keys(base)) {
        if (oldId in map) continue;
        if (feed.removed.replaced.some(r => r.old === oldId)) continue;
        if (feed.removed.expired.includes(oldId)) continue;
        const endField = base[oldId].split('|')[1];
        if (endField && endField !== 'PERM' && Date.parse(endField) <= Date.now()) continue; // reached its scheduled end
        // disappeared before its scheduled end: cancelled or withdrawn
        alerts.push({ id: `notam-removed:${oldId}`, kind: 'notam-removed', icao, at: now, title: '', notamId: oldId });
      }
    }
    st.setBaseline(icao, map);
  }
  if (alerts.length) st.pushAlerts(alerts);
}

// ---------------------------------------------------------------- SID / STAR changes (1.45)

/**
 * SID and STAR NOTAMs at the monitored aerodromes: new, changed, replaced, or gone before their scheduled end
 * (cancelled). Same rules as the runway NOTAMs: the first look at an airport only records what is there; a failed
 * refresh never counts as a removal.
 */
export function detectProcChanges(feed: NotamFeed) {
  const st = usePersist.getState();
  const alerts: Alert[] = [];
  const now = new Date().toISOString();
  for (const icao of activeAirports(st.prefs)) {
    if (feed.perSite[icao] && !feed.perSite[icao].ok) continue;
    const current = procNotams(feed.notams.filter(n => (n.locations.includes(icao) || n.queriedFor === icao)));
    const map: Record<string, string> = Object.fromEntries(current.map(p => [p.notam.id, `${notamSignature(p.notam)}§${procSummary(p)}§${p.effect}`]));
    const base = st.procBaseline?.[icao];
    if (base) {
      for (const p of current) {
        const id = p.notam.id, sig = map[id];
        const rep = feed.removed.replaced.find(r => r.by === id);
        const info = { procs: procSummary(p), effect: p.effect, notamId: id, icao, at: now, title: '' };
        if (!(id in base)) {
          if (rep && base[rep.old] != null) { if (base[rep.old] !== sig) alerts.push({ id: `proc-replaced:${id}`, kind: 'proc-replaced', from: rep.old, ...info }); }
          else alerts.push({ id: `proc-new:${id}`, kind: 'proc-new', ...info });
        } else if (base[id] !== sig) alerts.push({ id: `proc-changed:${id}:${sig.length}`, kind: 'proc-changed', ...info });
      }
      for (const [oldId, oldSig] of Object.entries(base)) {
        if (oldId in map || feed.removed.replaced.some(r => r.old === oldId) || feed.removed.expired.includes(oldId)) continue;
        const endField = oldSig.split('|')[1];
        if (endField && endField !== 'PERM' && Date.parse(endField) <= Date.now()) continue; // reached its scheduled end
        alerts.push({ id: `proc-removed:${oldId}`, kind: 'proc-removed', icao, at: now, title: '', notamId: oldId, procs: oldSig.split('§')[1] ?? '' });
      }
    }
    st.setProcBaseline(icao, map);
  }
  if (alerts.length) st.pushAlerts(alerts);
}

const CYCLE_WARN_DAYS = 7;
/**
 * The SIDs, STARs and approaches drawn from the NOC's chart readings belong to one chart cycle: say so a week before
 * it ends (the new cycle may change them) and once it has ended, once per cycle.
 */
export async function detectCycle() {
  const f = await loadCapIls().catch(() => null);
  const ends = new Map<number, string[]>();
  for (const [icao, end] of Object.entries(f?.cycles ?? {})) if (end != null) ends.set(end, [...(ends.get(end) ?? []), icao]);
  const st = usePersist.getState(), seen = new Set(st.cycleSeen ?? []), now = Date.now();
  const alerts: Alert[] = [];
  for (const [end, icaos] of ends) {
    const kind = now >= end ? 'cycle-ended' : end - now <= CYCLE_WARN_DAYS * 86400_000 ? 'cycle-soon' : null;
    if (!kind) continue;
    const key = `${kind}:${new Date(end).toISOString()}`;
    if (seen.has(key)) continue;
    alerts.push({ id: key, kind, icao: icaos[0], at: new Date().toISOString(), title: '', procs: icaos.sort().join(', '), until: new Date(end).toISOString() });
    st.markCycle(key);
  }
  if (alerts.length) st.pushAlerts(alerts);
}
