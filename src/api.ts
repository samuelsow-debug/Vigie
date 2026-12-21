// Data access: polling scheduler, request de-duplication, failure handling, and change detection.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { configSignature, parseAtis, selectArrivalBulletin, arrivalRunways, departureRunways } from '../shared/atis';
import { notamSignature } from '../shared/notam';
import { procNotams, procSummary } from '../shared/procNotam';
import { loadCapIls } from './ils';
import type { AtisBulletin, Notam } from '../shared/types';
import { activeAirports, demandAirports, HUBS, useLive, usePersist, type Alert, type FeedKey, type ManualAtis } from './store';
import { fetchScope } from './feedScope';
import { carryOver, sourcesDown, SOURCES_DOWN, type SiteStatus } from './feedHealth';
import { recordReading } from './etaStore';
import type { DemandAirport } from '../shared/aadc';

// Pin a request to its feed and mode, not just its URL. An aborted request can
// still resolve (for example, while parsing): only the current one may commit.
interface Pending { path: string; demo: boolean; controller: AbortController; response: Promise<unknown> }
const inflight = new Map<FeedKey, Pending>();
const AUTH_REQUIRED = 'authentication required';
const TIMEOUT_MS = 35_000; // the deployed feed functions have a 30 s budget

function cancel(key: FeedKey) {
  const old = inflight.get(key);
  if (!old) return;
  inflight.delete(key);
  old.controller.abort();
}

async function getJson(key: FeedKey, path: string, signal: AbortSignal, ids: string[]): Promise<unknown> {
  const res = await fetch(path, { signal, credentials: 'same-origin', headers: { accept: 'application/json' } });
  if (res.status === 401) throw new Error(AUTH_REQUIRED);
  const text = await res.text();
  let body: any;
  try { body = JSON.parse(text); } catch { throw new Error(`HTTP ${res.status}: non-JSON response`); }
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  // Some gateways return an HTTP 200 page or JSON error. Reject incomplete
  // envelopes here, before the previous data is replaced or alerts are computed.
  const record = (v: unknown) => v != null && typeof v === 'object' && !Array.isArray(v);
  const valid = record(body) && (
    key === 'wx' || key === 'atis' ? record(body.stations) && Array.isArray(body.sources)
    : key === 'demand' ? record(body.airports)
    : key === 'outlook' ? record(body.wx) && record(body.city)
    : key === 'notam' ? record(body.perSite) && record(body.rsc) && Array.isArray(body.notams)
      && ['expired', 'cancelled', 'replaced'].every(k => Array.isArray(body.removed?.[k]))
    : true);
  const fr = usePersist.getState().prefs.lang === 'fr';
  if (!valid) throw new Error(fr ? 'réponse de données invalide' : 'invalid feed response');
  if (key === 'notam') {
    for (const id of ids) if (typeof body.perSite[id]?.ok !== 'boolean') {
      body.perSite[id] = { ok: false, error: fr ? 'réponse absente' : 'missing site response' };
    }
  }
  return body;
}

async function load(key: FeedKey, path: string, demoArgs?: { ids: string[] }) {
  const { setFeed, ui } = useLive.getState();
  if (ui.authRequired) return null;
  const demo = usePersist.getState().prefs.demo;
  const old = inflight.get(key);
  // A scheduled poll can join a forced refresh of the same scope. Only the
  // original caller performs change detection and writes to the ETA log.
  if (old && old.demo === demo && (old.path === path || old.path === path + '&fresh=1')) {
    await old.response.catch(() => null);
    return null;
  }
  cancel(key);
  const controller = new AbortController();
  const response = demo
    ? import('./fixtures').then(m => m.demoFeed(key, demoArgs))
    : fetchScope(key, path, demoArgs?.ids ?? [], (url, ids) => getJson(key, url, controller.signal, ids));
  const pending = { path, demo, controller, response };
  inflight.set(key, pending);
  const current = () => inflight.get(key) === pending && usePersist.getState().prefs.demo === demo;
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  setFeed(key, { loading: true, lastAttempt: Date.now() });
  try {
    const raw = await response;
    if (!current()) return null;
    if (controller.signal.aborted) throw new Error('request timed out');
    // Keep panels stable: replace data in one step, keep previous data on failure. A feed that answers while the
    // sources behind it failed is a failure too (src/feedHealth.ts): what could not be refreshed keeps the last
    // data received, and the refresh is reported as failed.
    const data = demo ? raw : carryOver(key, useLive.getState().feeds[key].data, raw);
    if (!demo && sourcesDown(key, raw)) setFeed(key, { data, error: SOURCES_DOWN, loading: false });
    else setFeed(key, { data, error: null, lastOk: Date.now(), loading: false });
    return data;
  } catch (e) {
    if (!current()) return null;
    const error = controller.signal.aborted ? (usePersist.getState().prefs.lang === 'fr' ? 'délai d’attente dépassé' : 'request timed out')
      : e instanceof Error ? e.message : String(e);
    if (error === AUTH_REQUIRED) useLive.getState().setUi({ authRequired: true });
    setFeed(key, { error, loading: false });
    return null;
  } finally {
    clearTimeout(timer);
    if (inflight.get(key) === pending) inflight.delete(key);
  }
}

export function atisSourcesParam() {
  const s = usePersist.getState().prefs.atisSources;
  return (['aeroview', 'arinc', 'custom'] as const).filter(k => s[k]).join(',');
}

export async function refreshAll(force = false) {
  if (force && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vigie-refresh-tmi'));
    window.dispatchEvent(new Event('vigie-refresh-field'));
  }
  const { prefs } = usePersist.getState();
  const list = activeAirports(prefs);
  const ids = list.join(',');
  if (!ids) {
    for (const key of ['wx', 'atis', 'notam'] as const) {
      cancel(key);
      useLive.getState().setFeed(key, { loading: false, error: null, data: null, lastOk: null, lastAttempt: null });
    }
    return;
  }
  const f = force ? '&fresh=1' : '';
  // Run comparisons as each feed arrives. Waiting for the slowest sibling
  // would let an older NOTAM baseline be installed after a newer refresh.
  await Promise.all([
    load('wx', `/api/wx?ids=${ids}${f}`, { ids: list }),
    load('atis', `/api/atis?ids=${ids}&src=${atisSourcesParam()}${f}`, { ids: list }).then(data => {
      if (data && data === useLive.getState().feeds.atis.data) detectConfigChanges();
    }),
    load('notam', `/api/notam?ids=${ids}${f}`, { ids: list }).then(data => {
      if (!data || data !== useLive.getState().feeds.notam.data) return;
      detectNotamChanges(data as NotamFeed);
      detectProcChanges(data as NotamFeed);
    }),
  ]);
  if (!useLive.getState().ui.authRequired && prefs.demo === usePersist.getState().prefs.demo) void detectCycle();
}

export async function refreshOutlook(force = false) {
  const ids = HUBS.join(',');
  await load('outlook', `/api/outlook?ids=${ids}${force ? '&fresh=1' : ''}`, { ids: HUBS });
}

export async function refreshDemand(force = false) {
  if (force && typeof window !== 'undefined') {
    window.dispatchEvent(new Event('vigie-refresh-tmi'));
    window.dispatchEvent(new Event('vigie-refresh-field'));
  }
  // the monitored airports (map, GDP tabs, ETA log) and the Demand page's own graphs
  const prefs = usePersist.getState().prefs;
  const list = [...new Set([...activeAirports(prefs), ...demandAirports(prefs)])];
  if (!list.length) {
    cancel('demand');
    useLive.getState().setFeed('demand', { loading: false, error: null, data: null, lastOk: null, lastAttempt: null });
    return;
  }
  const feed = await load('demand', `/api/demand?ids=${list.join(',')}${force ? '&fresh=1' : ''}`, { ids: list }) as { airports?: Record<string, { ok: boolean; stale?: boolean; data?: DemandAirport; fetchedAt?: string }> } | null;
  // live readings feed the ETA log used to measure program delays (demo data never does)
  if (!prefs.demo && feed?.airports) {
    for (const [icao, e] of Object.entries(feed.airports)) {
      if (usePersist.getState().prefs.demo || useLive.getState().feeds.demand.data !== feed) break;
      if (e.ok && !e.stale && e.data) await recordReading(icao, e.data, e.fetchedAt ? Date.parse(e.fetchedAt) : Date.now());
    }
  }
}

export async function loadHealth() {
  if (usePersist.getState().prefs.demo) return;
  await load('health', '/api/health');
}

/** Polls while the page is visible; pauses in background tabs and catches up on return. */
export function useLiveData() {
  const locked = useLive(s => s.ui.authRequired);
  const airports = usePersist(s => activeAirports(s.prefs).join(','));
  const refreshSec = usePersist(s => s.prefs.refreshSec);
  const demo = usePersist(s => s.prefs.demo);
  const srcKey = usePersist(s => JSON.stringify(s.prefs.atisSources));
  const view = usePersist(s => s.prefs.view);
  const airportOpen = useLive(s => !!s.ui.airportFocus);
  const demandKey = usePersist(s => demandAirports(s.prefs).join(','));
  // Demonstration and live data never mix. When the mode changes, everything received in the other mode is dropped
  // before anything is loaded (a failed live refresh would otherwise leave demonstration data on screen as if it
  // were live), and so are the alerts and the baselines changes are detected against.
  const mode = useRef(demo);
  useLayoutEffect(() => {
    usePersist.getState().startTracking(demo ? 'demo' : 'live');
    // Clear before paint, including on a 401. Unlocking restarts all schedulers
    // immediately, even in manual mode and on the Outlook or Demand page.
    if (locked || mode.current !== demo) {
      mode.current = demo;
      for (const key of inflight.keys()) cancel(key);
      useLive.getState().resetFeeds();
    }
  }, [demo, locked]);
  useEffect(() => {
    if (locked) return;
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
  }, [airports, refreshSec, demo, srcKey, locked]);
  // AADC: every 2 min on the Demand page; every 5 min elsewhere, even in a background tab, so the ETA log
  // (used to measure program delays) keeps up while Vigie stays open.
  useEffect(() => {
    if (locked) return;
    const onDemand = view === 'demand' || airportOpen;
    const last = useLive.getState().feeds.demand.lastOk ?? 0;
    const loaded = useLive.getState().feeds.demand.data?.airports;
    const missing = [...airports.split(','), ...demandKey.split(',')].some(id => id && !loaded?.[id]);
    if (missing || (!airports && !demandKey) || Date.now() - last > (onDemand ? 90_000 : 240_000)) refreshDemand();
    const every = onDemand ? Math.max(120, refreshSec || 120) * 1000 : 300_000;
    const id = window.setInterval(() => refreshDemand(), every);
    return () => window.clearInterval(id);
  }, [view, demo, airports, demandKey, refreshSec, locked, airportOpen]);
  useEffect(() => {
    if (locked || view !== 'outlook') return;
    const catchUp = () => {
      const last = useLive.getState().feeds.outlook.lastOk ?? 0;
      if (!document.hidden && Date.now() - last > 10 * 60_000) refreshOutlook();
    };
    catchUp();
    const id = window.setInterval(catchUp, 15 * 60_000);
    document.addEventListener('visibilitychange', catchUp);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', catchUp); };
  }, [view, demo, locked]);
}

// ---------------------------------------------------------------- ATIS helpers

export interface AtisFeed {
  generatedAt: string;
  stations: Record<string, { bulletins: AtisBulletin[]; errors: Record<string, string>; notes: Record<string, string> }>;
  sources: Array<{ source: string; configured: boolean; requested: boolean }>;
}

export function manualAtisFor(icao: string, entries: ManualAtis[], demo: boolean) {
  return entries.find(m => m.icao === icao && !!m.demo === demo);
}

/** All bulletins for an airport, including a manually pasted one when enabled. */
export function bulletinsFor(icao: string, feed: AtisFeed | null): AtisBulletin[] {
  const { prefs, manualAtis } = usePersist.getState();
  const list = (feed?.stations[icao]?.bulletins ?? []).filter(b => b.source === 'fixture' || (Object.hasOwn(prefs.atisSources,b.source) && prefs.atisSources[b.source as keyof typeof prefs.atisSources]));
  if (prefs.atisSources.manual) {
    const m = manualAtisFor(icao, manualAtis, prefs.demo);
    // HHMMZ has no date. Resolve it once against the paste time so yesterday's
    // saved ATIS cannot become current again at the same hour today.
    if (m && !m.unverified && Number.isFinite(Date.parse(m.pastedAt))) {
      list.push(parseAtis(m.text, { station: icao, source: 'manual', retrievedAt: m.pastedAt, ref: new Date(m.pastedAt) }));
    }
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
    // A fallback source can return an older bulletin. Never roll back the
    // comparison time, even across successive letters with identical runways.
    if (prev?.time && (!sel.broadcastTime || sel.broadcastTime < prev.time)) continue;
    const arr = arrivalRunways(sel), dep = departureRunways(sel);
    if (prev && prev.sig !== sig && sel.broadcastTime) {
      alerts.push({
        id: `config:${icao}:${sel.broadcastTime}:${sig}`, kind: 'config', icao, at: new Date().toISOString(), title: '',
        from: fmtCfg(prev.arr, prev.dep), to: fmtCfg(arr, dep), letter: sel.letter, broadcastTime: sel.broadcastTime,
      });
    }
    if (!prev || prev.sig !== sig || prev.time !== sel.broadcastTime || prev.letter !== sel.letter) st.setLastConfig(icao, { sig, letter: sel.letter, time: sel.broadcastTime, arr, dep });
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

const RUNWAY_CATS = new Set(['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY']);

export function detectNotamChanges(feed: NotamFeed) {
  const st = usePersist.getState();
  const alerts: Alert[] = [];
  const now = new Date().toISOString();
  for (const icao of activeAirports(st.prefs)) {
    if (!feed.perSite[icao]?.ok) continue; // failed refresh: never treat as removals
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
    if (!feed.perSite[icao]?.ok) continue;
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
