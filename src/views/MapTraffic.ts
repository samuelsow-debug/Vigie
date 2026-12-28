// Live traffic layer: polling (server proxy to adsb.fi, or invented demo aircraft) and drawing.
// Polls only while the layer is on and the page is visible; a map move asks again only when the view leaves the area
// already fetched. Positions are community ADS-B / MLAT, not ATC surveillance.
import { motionFor, positionAt, reportedSegments, type Motion } from './trafficMotion';
import L from 'leaflet';
import type { TrafficTags } from './useTrafficTags';
import { useEffect, useRef, useState } from 'react';
import { distBrg } from '../../shared/procedures';
import { CANADA_BOX, altBand, altHundreds, demoTraffic, emergencyOf, esc, fadeThirds, filterTraffic, trafficTooltip, trailPieces, type Role, type T, type TrafficAc, type TrafficResult, type TrailStore } from '../../shared/traffic';

export interface TrafficState {
  state: 'idle' | 'loading' | 'ok' | 'quota' | 'error';
  ac: TrafficAc[];
  fetchedAt?: number;
  retryAt?: number;
  scanning?: boolean;
  error?: string;
  area?: TrafficResult['area'];
  /** the view reaches beyond the 250 NM the source allows */
  capped?: boolean;
  demo?: boolean;
  configured?: boolean;
  stale?: boolean;
  quotaLeft?: number | null;
  /** more aircraft in the area than are kept */
  truncated?: boolean;
}

const MAX_R = 250;
/** A failed refresh may keep the original snapshot briefly, never indefinitely. */
export const TRAFFIC_MAX_AGE_MS = 120_000;
export const TRAFFIC_REQUEST_TIMEOUT_MS = 15_000;
export type TrafficArea = TrafficResult['area'] & { capped: boolean };

const wrapLon = (lon: number) => lon >= -180 && lon <= 180 ? lon : ((lon % 360 + 540) % 360) - 180;

/** Use a point query locally and outward-rounded readsb bounds for larger views. */
export function viewArea(m: L.Map): TrafficArea {
  const c = m.getCenter(), b = m.getBounds();
  const corners = [b.getNorthEast(), b.getNorthWest(), b.getSouthEast(), b.getSouthWest()];
  const r = Math.max(...corners.map(p => distBrg([c.lat, c.lng], [p.lat, p.lng]).nm));
  const point = { lat: c.lat, lon: wrapLon(c.lng), r: Math.max(25, Math.min(MAX_R, Math.ceil(r))), capped: r > MAX_R };
  const [ne, nw, se] = corners;
  // Leave room for the server's quarter-degree centre rounding. Corner distances
  // alone underestimate the width if the map displays multiple copies of Earth.
  if (r <= MAX_R - 11 && ne.lng - nw.lng < 180) return point;
  const west = Math.floor(nw.lng * 4) / 4, east = Math.ceil(ne.lng * 4) / 4;
  const span = east - west >= 360 ? [-180, 180] : [wrapLon(west), wrapLon(east)];
  const box = [Math.floor(se.lat * 4) / 4, Math.ceil(ne.lat * 4) / 4, ...span].join(',');
  return { ...point, box };
}

const [south, north, west, east] = CANADA_BOX.split(',').map(Number);
export function wideCanadaView({ lat, lon, box }: TrafficArea): boolean {
  return !!box && lat >= south && lat <= north && lon >= west && lon <= east;
}

/** Owns one polling session. Map/visibility events share cancellation, backoff and snapshot expiry. */
export function startTrafficPolling(o: {
  area: () => TrafficArea; visible: () => boolean; everySec: number; demo: boolean;
  initial?: TrafficState; onState: (state: TrafficState) => void;
}): { refresh: () => void; move: () => void; visibility: () => void; stop: () => void } {
  type Timer = ReturnType<typeof setTimeout>;
  let stopped = false, timer: Timer | undefined, moveTimer: Timer | undefined, expiryTimer: Timer | undefined;
  let generation = 0, retryAt = 0;
  let active: { id: number; controller: AbortController; area: TrafficArea; timeout?: Timer } | null = null;
  let current: TrafficState = o.initial && Boolean(o.initial.demo) === o.demo ? o.initial : { state: 'idle', ac: [] };
  let lastArea = current.area;
  let batch = 1, nextBatchAt = 0, quotaFailures = 0;
  const batches = new Map<number, { at: number; result: TrafficResult }>();
  const canadaAge = 300_000;
  // Overlapping circles can retain an older sighting after the newer
  // circle has been refreshed. Never replay that older fix.
  const latestFix = new Map<string, number>();
  const maxAge = (s: TrafficState) => s.area?.requestedRegions ? canadaAge : TRAFFIC_MAX_AGE_MS;
  // Replace a whole batch, including empty responses. Keep the other two on
  // screen while refreshing and expire each independently during outages.
  function nationalSnapshot(state: TrafficState): TrafficState {
    const aircraft = new Map<string, TrafficAc>();
    const regions = new Map<string, { lat: number; lon: number; r: number }>();
    const cutoff = Date.now() - canadaAge - 60_000;
    for (const [hex, time] of latestFix) if (time < cutoff) latestFix.delete(hex);
    let oldest = Infinity, truncated = false;
    for (const [id, { at, result }] of batches) {
      if (Date.now() - at >= canadaAge) { batches.delete(id); continue; }
      oldest = Math.min(oldest, at);
      truncated ||= !!result.truncated;
      for (const p of result.area.regions ?? []) regions.set(p.lat + ',' + p.lon, p);
      for (const x of result.ac) {
        const observedAt = x.observedAt ?? at - (x.age ?? 0) * 1000;
        if (observedAt > (aircraft.get(x.h)?.observedAt ?? -Infinity)) aircraft.set(x.h, { ...x, observedAt });
      }
    }
    for (const [hex, fix] of aircraft) {
      if (fix.observedAt! < (latestFix.get(hex) ?? -Infinity)) aircraft.delete(hex);
      else latestFix.set(hex, fix.observedAt!);
    }
    return { ...state, area: { ...state.area!, regions: [...regions.values()] },
      ac: [...aircraft.values()], fetchedAt: batches.size ? oldest : state.fetchedAt,
      stale: state.stale || (!batches.size && state.fetchedAt != null), truncated };
  }
  const everyMs = Math.max(5_000, o.everySec * 1000);
  const validTime = (s?: string | null) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : undefined; };
  const retained = (s: TrafficState) => s.fetchedAt != null && Date.now() - s.fetchedAt < maxAge(s);
  const inside = (a: TrafficResult['area'], b?: TrafficResult['area']) => Boolean(b && (
    a.box || b.box ? a.box === b.box : distBrg([b.lat, b.lon], [a.lat, a.lon]).nm + a.r <= b.r + 2
  ));
  const limited = (a: TrafficArea, area = current.area) => a.capped && !!area && !area.box && area.r === MAX_R;
  const newerLocal = (at: number | undefined, a: TrafficArea, returned?: TrafficResult['area']) => at != null && current.fetchedAt != null
    && at < current.fetchedAt && retained(current)
    && (inside(a, current.area) || Boolean(returned && inside(returned, current.area)));
  function emit(next: TrafficState) {
    if (stopped) return;
    current = next.area?.requestedRegions ? nationalSnapshot(next) : next;
    clearTimeout(expiryTimer);
    if (current.area?.requestedRegions && batches.size && current.fetchedAt != null) {
      expiryTimer = setTimeout(() => emit(current), current.fetchedAt + canadaAge - Date.now());
    } else if (current.ac.length && current.fetchedAt != null) {
      const remaining = current.fetchedAt + maxAge(current) - Date.now();
      if (remaining <= 0) current = { ...current, ac: [], stale: true };
      else expiryTimer = setTimeout(() => emit({ ...current, ac: [], stale: true }), remaining);
    }
    o.onState(current);
  }
  function expire() {
    if (current.area?.requestedRegions && batches.size && !retained(current)) emit(current);
    else if (current.ac.length && !retained(current)) emit({ ...current, ac: [], stale: true });
  }
  function cancel() {
    generation++;
    if (active) { clearTimeout(active.timeout); active.controller.abort(); active = null; }
  }
  function schedule() {
    clearTimeout(timer);
    if (o.area().canada && !current.area?.openSky) {
      if (nextBatchAt && !stopped && o.visible()) timer = setTimeout(refresh, Math.max(0, nextBatchAt - Date.now()));
      return;
    }
    if (!stopped && o.visible()) timer = setTimeout(refresh, o.area().box ? 60_000 : retryAt > Date.now() ? Math.min(retryAt - Date.now(), 15 * 60_000) : everyMs);
  }
  function failed(error: string | undefined, area: TrafficArea, result?: TrafficResult) {
    // A timestamped empty cache is a valid last-good snapshot. A null-time error answer is not.
    const at = validTime(result?.fetchedAt);
    const serverCopy = result != null && at != null && Date.now() - at < TRAFFIC_MAX_AGE_MS && !newerLocal(at, area, result.area);
    const snapshot: TrafficState = serverCopy ? { ...current, ac: result.ac, fetchedAt: at, area: result.area ?? area } : current;
    if (serverCopy) lastArea = snapshot.area;
    // With no retained positions, describe the failed request, not an old local circle.
    const shownArea = retained(snapshot) ? snapshot.area : result?.area ?? area;
    emit({ ...current, ...snapshot, scanning: false, area: shownArea, state: retryAt > Date.now() ? 'quota' : result?.stale && !error ? 'ok' : 'error',
      ac: retained(snapshot) ? snapshot.ac : [], stale: snapshot.fetchedAt != null,
      error, retryAt: retryAt || undefined, capped: limited(area, shownArea),
      configured: result?.configured ?? current.configured, quotaLeft: result?.quotaLeft ?? current.quotaLeft });
  }
  async function refresh() {
    if (stopped) return;
    clearTimeout(timer);
    expire();
    if (!o.visible()) return;
    const a = o.area();
    if (a.canada && nextBatchAt > Date.now()) { schedule(); return; }
    nextBatchAt = 0;
    // adsb.fi quota must not block switching to the independent wide feed.
    if (a.box) retryAt = 0;
    if (retryAt > Date.now()) { if (current.capped !== limited(a)) emit({ ...current, capped: limited(a) }); schedule(); return; }
    if (o.demo) {
      const now = Date.now();
      lastArea = a;
      emit({ state: 'ok', ac: demoTraffic(now), fetchedAt: now, demo: true, area: a, capped: false });
      schedule(); return;
    }
    // The timer and visibility event must not duplicate an in-flight request for the same area.
    if (active && inside(a, active.area)) return;
    cancel();
    const id = generation, controller = new AbortController();
    const request = { id, controller, area: a, timeout: undefined as Timer | undefined };
    active = request;
    if (current.state === 'idle') emit({ ...current, state: 'loading', capped: false });
    try {
      const answer = fetch(`/api/tracks?what=traffic&lat=${a.lat.toFixed(3)}&lon=${a.lon.toFixed(3)}&r=${a.r}${a.canada ? '&canada=' + batch : ''}${a.box ? `&box=${a.box}` : ''}`, { signal: controller.signal })
        .then(async r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<TrafficResult>; });
      const timeout = new Promise<never>((_, reject) => {
        request.timeout = setTimeout(() => { controller.abort(); reject(new Error('Traffic request timed out')); }, a.canada ? 55_000 : a.box ? 55_000 : TRAFFIC_REQUEST_TIMEOUT_MS);
      });
      const j = await Promise.race([answer, timeout]);
      // Includes slow body parsing, and fetch implementations that finish despite an abort.
      if (stopped || id !== generation) return;
      if (!j || !Array.isArray(j.ac)) throw new Error('Invalid traffic response');
      const at = validTime(j.fetchedAt);
      if (at != null && at > Date.now() + 10_000) throw new Error('Traffic snapshot time is in the future');
      const nextRetryAt = validTime(j.retryAt) ?? 0;
      if (at == null && (j.ac.length || (!j.error && nextRetryAt <= Date.now()))) throw new Error('Traffic response has no snapshot time');
      // Regional adsb.fi cooldown is enforced server-side. Keep polling
      // OpenSky on its own schedule even if the backup has exhausted its quota.
      retryAt = nextRetryAt;
      if (a.canada && j.area?.requestedRegions) {
        const throttled = retryAt > Date.now();
        const success = at != null && !j.stale && !j.error;
        if (success && at >= (batches.get(batch)?.at ?? -Infinity)) batches.set(batch, { at, result: j });
        // Give the provider at least a minute between batches and back off
        // repeated quota failures even when Retry-After is short.
        quotaFailures = throttled ? Math.min(6, quotaFailures + 1) : 0;
        if (throttled) retryAt = Math.max(retryAt, Date.now() + 60_000 * 2 ** (quotaFailures - 1));
        const delay = 50_000;
        nextBatchAt = Math.max(Date.now() + delay, retryAt);
        if (!throttled) batch = batch % 3 + 1;
        const prior = current.area?.requestedRegions ? current.area : undefined;
        emit({ state: throttled ? 'quota' : j.error ? 'error' : 'ok',
          scanning: !throttled && batches.size < 3 && success,
          area: { ...prior, ...j.area }, configured: j.configured,
          fetchedAt: prior ? current.fetchedAt : undefined, ac: [], quotaLeft: j.quotaLeft,
          error: j.error, retryAt: retryAt || undefined });
      }
      else if (j.error || j.stale || retryAt > Date.now()) failed(j.error, a, j);
      else if (newerLocal(at, a, j.area)) {
        // Different server instances may have differently aged caches; do not move a covered view backwards.
        emit({ ...current, state: 'ok', error: undefined, retryAt: undefined, capped: limited(a) });
      }
      else {
        if (a.canada) { batches.clear(); latestFix.clear(); batch = 1; quotaFailures = 0; }
        lastArea = j.area ?? a;
        emit({ state: 'ok', ac: j.ac, fetchedAt: at, configured: j.configured, area: j.area ?? a,
          capped: limited(a, j.area ?? a), stale: false, quotaLeft: j.quotaLeft, truncated: j.truncated });
      }
    } catch (e) {
      if (!stopped && id === generation) failed(e instanceof Error ? e.message : String(e), a);
    } finally {
      clearTimeout(request.timeout);
      if (!stopped && id === generation) {
        active = null;
        if (a.canada && !current.area?.openSky && !nextBatchAt) nextBatchAt = Date.now() + 60_000;
        schedule();
      }
    }
  }
  const move = () => {
    if (o.area().canada) return;
    if (stopped) return;
    clearTimeout(moveTimer);
    // Invalidate a superseded request now. Only the replacement waits for the pan to settle.
    if (active && !inside(o.area(), active.area)) {
      cancel();
      schedule(); // keep regular polling if the pan ends back inside the last successful area
    }
    moveTimer = setTimeout(() => {
      if (stopped) return;
      const area = o.area();
      if (!inside(area, active?.area ?? lastArea)) void refresh();
      else if (limited(area) !== current.capped) emit({ ...current, capped: limited(area) });
    }, 1200);
  };
  const visibility = () => {
    // Keep a pending national sweep through brief iPad tab changes.
    if (o.area().canada && !current.area?.openSky && current.state !== 'idle') {
      expire();
      if (!active) schedule();
      return;
    }
    clearTimeout(timer);
    if (o.visible()) void refresh();
    else cancel();
  };
  // Refresh-rate changes retain the last snapshot and the provider's backoff.
  retryAt = current.retryAt ?? 0;
  emit(current);
  void refresh();
  return { refresh: () => { void refresh(); }, move, visibility, stop: () => {
    stopped = true; cancel(); clearTimeout(timer); clearTimeout(moveTimer); clearTimeout(expiryTimer);
  } };
}

// Keep the displayed feed separate from the replacement polling session.
// A new poll emits idle, then loading, before its first usable response.
export function trafficHandover(old: TrafficState, next: TrafficState, now: number): TrafficState {
  if (next.state !== 'idle' && next.state !== 'loading') return next;
  if (old.demo || next.demo || old.stale || !old.ac.length || old.fetchedAt == null ||
      now >= old.fetchedAt + TRAFFIC_MAX_AGE_MS) return next;
  return { ...old, state: 'loading', scanning: false };
}

export function useTraffic(map: React.MutableRefObject<L.Map | null>, mapReady: boolean, on: boolean, demo: boolean, everySec: number, canadaRequest = 0): TrafficState {
  const [st, setSt] = useState<TrafficState>({ state: 'idle', ac: [] });
  const last = useRef<TrafficState>({ state: 'idle', ac: [] });
  useEffect(() => {
    const m = map.current;
    if (!on || !mapReady || !m) { last.current = { state: 'idle', ac: [] }; setSt(last.current); return; }
    const national = canadaRequest > 0;
    const previous = last.current;
    let handover: ReturnType<typeof setTimeout> | undefined;
    const poll = startTrafficPolling({ area: () => national
      ? { lat: 60, lon: -97, r: 250, box: CANADA_BOX, canada: true, capped: false }
      : viewArea(m), visible: () => !document.hidden, everySec, demo,
      initial: national || last.current.area?.canada ? undefined : last.current, onState: s => {
        clearTimeout(handover);
        const displayed = demo ? s : trafficHandover(previous, s, Date.now());
        const publish = (value: TrafficState) => { last.current = value; setSt(value); };
        publish(displayed);
        if (displayed !== s) handover = setTimeout(() => publish(s),
          Math.max(0, previous.fetchedAt! + TRAFFIC_MAX_AGE_MS - Date.now()));
      } });
    m.on('moveend', poll.move);
    document.addEventListener('visibilitychange', poll.visibility);
    return () => { clearTimeout(handover); poll.stop(); m.off('moveend', poll.move); document.removeEventListener('visibilitychange', poll.visibility); };
  }, [on, mapReady, demo, everySec, canadaRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}

// ---------------------------------------------------------------- drawing

/** Amber arrivals (↓), blue departures (↑), their estimates in yellow and light blue (↓? ↑?), and grey others. Emergency markers keep priority. */
export const ROLE_COL = { probable: '#abe6ff', probableArr: '#fde047', arr: '#f59e0b', dep: '#48bfff', oth: '#94a3b8', plain: '#60a5fa' } as const;
// Choose by the surface behind the symbol, which can differ from the app theme.
export const departureBlue = (dark: boolean) => dark ? ROLE_COL.dep : '#0064d9';
const FADE = [0.38, 0.68, 0.98] as const;

export interface DrawOpts {
  tags?: TrafficTags;
  animateAt?: number;
  slowFeed?: boolean;
  probable?: ReadonlySet<string>;
  alt: 'all' | 'high' | 'low'; ground: boolean;
  /** Retained positions are visibly different from a fresh source snapshot. */
  stale?: boolean;
  /** the role of each aircraft when arrivals / departures are known (colours them; others grey) */
  role?: ((x: TrafficAc) => Role | null) | null;
  /** a line for the tooltip: "Arriving CYYZ from KORD (FAA arrival list)" */
  roleNote?: (x: TrafficAc) => string | null;
  departureColor?: string;
  /** history trails: the positions seen since the map opened, over the last windowMs */
  trail?: { store: TrailStore; windowMs: number; now: number } | null;
}

const PLANE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 1.6c.7 0 1.2.9 1.2 2v5.2l8.3 4.6v2.1l-8.3-2.5v4.7l2.3 1.7v1.7L12 20.2l-3.5 1v-1.7l2.3-1.7V13l-8.3 2.5v-2.1l8.3-4.6V3.6c0-1.1.5-2 1.2-2z"/></svg>';
type PickAircraft = (x: TrafficAc, tooltip: string) => void;
export function createTrafficLayer(map?: L.Map): {
  group: L.LayerGroup;
  update: (list: TrafficAc[], o: DrawOpts, t: T, lang: 'en' | 'fr', onPick?: PickAircraft) => void;
  clear: () => void;
} {
  const g = L.layerGroup();
  // Keep the renderer in the group so removing traffic also removes its canvas.
  const renderer = L.canvas({ padding: 0.2 });
  g.addLayer(renderer);
  type AircraftMarker = { motion?: Motion; pixel?: L.Point; drawn?: L.Point; outside?: boolean; lead?: boolean; marker: L.Marker; lon: number; ac: TrafficAc; pick?: PickAircraft; html: string; className: string; tooltip: string; z: number };
  const markers = new Map<string, AircraftMarker>();
  const paths = new Map<string, L.Polyline>();
  const leaving = new Map<string, L.Marker>();
  function removeLeaving() {
    for (const marker of leaving.values()) g.removeLayer(marker);
    leaving.clear();
  }
  // One animation loop per map. Leaflet rounds marker coordinates to pixels,
  // so translate only the fractional remainder for smooth slow movement.
  let frame = 0, lastDraw = 0, lastLabels = 0, zooming = false;
  function stop() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }
  function scheduleFrame() {
    if (map && !frame && !zooming && !document.hidden && typeof requestAnimationFrame === 'function')
      frame = requestAnimationFrame(draw);
  }
  function draw() {
    frame = 0;
    if (!map || zooming || document.hidden || !map.hasLayer(g)) return;
    const now = Date.now(), zoom = map.getZoom();
    if (now - lastDraw < (zoom < 7 ? 120 : 32)) { scheduleFrame(); return; }
    lastDraw = now;
    const bounds = map.getBounds().pad(0.15);
    const compact = zoom <= 5;
    const tolerance = compact ? 0.06 : zoom < 8 ? 0.025 : 0.005;
    let moving = false;
    for (const entry of markers.values()) {
      const m = entry.motion;
      if (!m || entry.outside) continue;
      const target = positionAt(m, now);
      const el = entry.marker.getElement();
      if (!el) continue;
      const inView = bounds.contains(target);
      if (!inView) {
        // After a jump, don't strand the old icon inside the viewport.
        if (!entry.pixel || entry.drawn) {
          entry.marker.setLatLng(target);
          entry.pixel = map.project(target).round();
          entry.drawn = undefined;
          el.style.translate = '';
          el.style.removeProperty('--lead-size');
        }
        // A fast aircraft may enter a close-up before its next report.
        if (now < m.until && bounds.intersects(L.latLngBounds(target, positionAt(m, m.until)))) moving = true;
        else entry.outside = true;
        continue;
      }
      if (now < m.until) moving = true;
      const p = map.project(target);
      // Most movements at Canada scale are a tiny fraction of one pixel.
      // Coalesce WebKit style writes, keeping the last fractional remainder.
      const paused = now >= m.until;
      if (entry.drawn && Math.abs(entry.drawn.x - p.x) < tolerance &&
          Math.abs(entry.drawn.y - p.y) < tolerance && el.classList.contains('ac-paused') === paused) continue;
      entry.drawn = p;
      el.classList.toggle('ac-paused', paused);
      const dx = p.x - Math.round(p.x), dy = p.y - Math.round(p.y);
      if (!entry.pixel || entry.pixel.x !== Math.round(p.x) || entry.pixel.y !== Math.round(p.y)) {
        entry.marker.setLatLng(target);
        entry.pixel = p.round();
      }
      el.style.translate = dx.toFixed(2) + 'px ' + dy.toFixed(2) + 'px';
      if (entry.lead) {
        const delta = map.project(m.fix).subtract(p);
        const length = Math.hypot(delta.x, delta.y) - (compact ? 5 : 10);
        if (length > 0) {
          el.style.setProperty('--lead-size', length.toFixed(1) + 'px');
          el.style.setProperty('--lead-angle', Math.atan2(delta.y, delta.x) + 'rad');
        } else if (el.style.getPropertyValue('--lead-size')) el.style.removeProperty('--lead-size');
      }
    }
    if (zoom >= 8 && now - lastLabels >= 1200) { lastLabels = now; map.fire('trafficupdate'); }
    if (moving) scheduleFrame();
  }
  function pauseZoom() { removeLeaving(); zooming = true; stop(); }
  function resume() {
    for (const entry of markers.values()) {
      entry.outside = false;
      if (!zooming) continue;
      entry.drawn = undefined;
      entry.pixel = undefined;
    }
    zooming = false;
    lastDraw = 0;
    scheduleFrame();
  }
  function visibility() { if (document.hidden) stop(); else resume(); }
  if (map && typeof document !== 'undefined') {
    map.on('zoomstart', pauseZoom).on('zoomend moveend', resume);
    document.addEventListener('visibilitychange', visibility);
  }
  const update = (list: TrafficAc[], o: DrawOpts, t: T, lang: 'en' | 'fr', onPick?: PickAircraft) => {
    const now = Date.now();
    const animate = map && o.animateAt != null && !o.stale && typeof requestAnimationFrame === 'function';
    removeLeaving();
    let animated = false;
    const shown = filterTraffic(list, o), present = new Set<string>(), presentPaths = new Set<string>();
    const centre = map?.getCenter?.().lng ?? 0;
    for (const x of shown) {
      const lon = x.lon + 360 * Math.round((centre - x.lon) / 360);
      if (present.has(x.h)) continue;
      present.add(x.h);
      const band = altBand(x.a), em = emergencyOf(x), role = o.role ? o.role(x) : null;
      const probable = role && !em && o.probable?.has(x.h);
      const arrow = probable ? (role === 'arr' ? ' ↓?' : ' ↑?') : role === 'arr' ? ' ↓' : role === 'dep' ? ' ↑' : '';
      const label = `${x.c ?? x.h.toUpperCase()} ${altHundreds(x.a)}${arrow}`.trim();
      const roleCls = probable ? ` ac-${role} ac-probable` : o.role && !em ? ` ac-${role ?? 'oth'}` : '';
      let entry = markers.get(x.h);
      const motion = animate ? motionFor(x, lon, o.animateAt!, now, entry?.motion, o.slowFeed) : undefined;
      const lead = !!motion && !!o.trail;
      if (motion) animated = true;
      const className = `ac${motion ? ' ac-estimated' : ''}${lead ? ' ac-lead' : ''} ac-${band}${roleCls}${em ? ' ac-em' : ''}${x.src === 'mlat' ? ' ac-mlat' : ''}${o.stale ? ' ac-stale' : ''}`;
      const tag = o.tags && !o.tags.visible(x.h) ? '' : `<span class="ac-l">${esc(label)}</span>`;
      const html = `<i data-ac="${esc(x.c ?? x.h)}"${role ? ` data-role="${role}"` : ''} style="transform:rotate(${Math.round(x.trk ?? 0)}deg)">${PLANE}</i>${tag}`;
      const note = o.roleNote?.(x);
      const tooltip = trafficTooltip(x, t, lang) + (note ? `<br><b class="ac-role-t ac-role-${role}">${esc(note)}</b>` : '')
        + (motion ? '<br>≈ ' + (lang === 'fr' ? 'Position estimée' : 'Estimated position') : '')
        + (o.stale ? `<br><b class="ac-stale-t">${esc(t('tf.staleTip'))}</b>` : '');
      const z = em ? 1000 : role ? 500 : band === 'gnd' ? -500 : 0;
      const icon = () => L.divIcon({ className, html, iconSize: [20, 20], iconAnchor: [10, 10] });
      if (!entry) {
        const marker = L.marker([x.lat, lon], { icon: icon(), keyboard: false, zIndexOffset: z })
          .bindTooltip(tooltip, { direction: 'top', offset: [0, -10], className: 'ac-tip' });
        if (animate && !em && shown.length < 300) marker.once('add', () => {
          marker.getElement()?.animate?.([{ opacity: 0 }, {}], { duration: 550, easing: 'ease-out' });
        });
        marker.addTo(g);
        entry = { marker, lon, ac: x, pick: o.tags?.pick ?? onPick, html, className, tooltip, z };
        const record = entry;
        marker.on('click', () => {
          if (record.pick) { marker.closeTooltip(); record.pick(record.ac, record.tooltip); }
          else marker.openTooltip();
        });
        markers.set(x.h, entry);
      } else {
        if (!motion && (entry.motion || entry.ac.lat !== x.lat || entry.lon !== lon)) {
          entry.marker.setLatLng([x.lat, lon]);
          const el = entry.marker.getElement?.();
          if (el) el.style.translate = '';
        }
        if (entry.html !== html || entry.className !== className) entry.marker.setIcon(icon());
        if (entry.tooltip !== tooltip) entry.marker.setTooltipContent(tooltip);
        if (entry.z !== z) entry.marker.setZIndexOffset(z);
        Object.assign(entry, { lon, ac: x, pick: o.tags?.pick ?? onPick, html, className, tooltip, z });
      }
      entry.motion = motion;
      entry.outside = false;
      entry.pixel = undefined;
      entry.drawn = undefined;
      entry.lead = lead;
      if (o.trail && o.trail.windowMs > 0) {
        const col = probable ? (role === 'arr' ? ROLE_COL.probableArr : ROLE_COL.probable) : role === 'dep' ? o.departureColor ?? ROLE_COL.dep
          : o.role ? ROLE_COL[role ?? 'oth'] : ROLE_COL.plain;
        let n = 0;
        for (const piece of trailPieces(o.trail.store.get(x.h), o.trail.windowMs, o.trail.now, x)) {
          for (const part of reportedSegments(piece, lon)) for (const f of fadeThirds(part.points, o.trail.windowMs, x.observedAt ?? o.trail.now)) {
            const key = `${x.h}:${n++}`;
            presentPaths.add(key);
            const style = { color: col, dashArray: part.sparse ? '5 4' : '', weight: (role ? 2.5 : 1.7) + f.band * 0.55, opacity: FADE[f.band] * (o.role && !role ? 0.88 : 1) * (o.stale ? 0.65 : 1) };
            const path = paths.get(key);
            const points = f.ll;
            if (path) path.setLatLngs(points).setStyle(style);
            else paths.set(key, L.polyline(points, { ...style, renderer, interactive: false, className: `ac-trail${role ? ` ac-trail-${role}` : ''}` }).addTo(g));
          }
        }
      }
    }
    for (const [h, entry] of markers) if (!present.has(h)) {
      const marker = entry.marker;
      marker.closeTooltip();
      marker.off();
      markers.delete(h);
      const el = animate && !emergencyOf(entry.ac) && marker.getElement?.();
      if (el && typeof el.animate === 'function') {
        el.style.pointerEvents = 'none';
        el.setAttribute('aria-hidden', 'true');
        leaving.set(h, marker);
        const fade = el.animate([{}, { opacity: 0 }], { duration: 380, fill: 'forwards' });
        fade.onfinish = fade.oncancel = () => {
          if (leaving.get(h) !== marker) return;
          leaving.delete(h);
          g.removeLayer(marker);
        };
      } else g.removeLayer(marker);
    }
    for (const [key, path] of paths) if (!presentPaths.has(key)) { g.removeLayer(path); paths.delete(key); }
    if (animated) scheduleFrame(); else stop();
    map?.fire('trafficupdate');
  };
  return { group: g, update, clear: () => {
    stop();
    if (map && typeof document !== 'undefined') {
      map.off('zoomstart', pauseZoom).off('zoomend moveend', resume);
      document.removeEventListener('visibilitychange', visibility);
    }
    for (const entry of markers.values()) entry.marker.off();
    leaving.clear(); markers.clear(); paths.clear(); g.clearLayers();
    map?.fire('trafficupdate');
  } };
}
