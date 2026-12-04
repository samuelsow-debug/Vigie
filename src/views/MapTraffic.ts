// Live traffic layer: polling (server proxy to adsb.lol, or invented demo aircraft) and drawing.
// Polls only while the layer is on and the page is visible; a map move asks again only when the view leaves the area
// already fetched. Positions are community ADS-B / MLAT, not ATC surveillance.
import L from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import { distBrg } from '../../shared/procedures';
import { altBand, altHundreds, demoTraffic, emergencyOf, esc, filterTraffic, trafficTooltip, type T, type TrafficAc, type TrafficResult } from '../../shared/traffic';

export interface TrafficState {
  state: 'idle' | 'loading' | 'ok' | 'quota' | 'error';
  ac: TrafficAc[];
  fetchedAt?: number;
  retryAt?: number;
  error?: string;
  area?: { lat: number; lon: number; r: number };
  /** the view reaches beyond the 250 NM the source allows */
  capped?: boolean;
  demo?: boolean;
  configured?: boolean;
  stale?: boolean;
  quotaLeft?: number | null;
}

const MAX_R = 250;

/** Centre and radius (NM) of the circle that covers the map view, capped at 250 NM. */
export function viewArea(m: L.Map): { lat: number; lon: number; r: number; capped: boolean } {
  const c = m.getCenter(), ne = m.getBounds().getNorthEast();
  const r = distBrg([c.lat, c.lng], [ne.lat, ne.lng]).nm;
  return { lat: c.lat, lon: c.lng, r: Math.max(25, Math.min(MAX_R, Math.ceil(r))), capped: r > MAX_R };
}

export function useTraffic(map: React.MutableRefObject<L.Map | null>, mapReady: boolean, on: boolean, demo: boolean, everySec: number): TrafficState {
  const [st, setSt] = useState<TrafficState>({ state: 'idle', ac: [] });
  const last = useRef<{ lat: number; lon: number; r: number } | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!on || !mapReady || !m) { setSt({ state: 'idle', ac: [] }); last.current = null; return; }
    let stop = false, timer: number | undefined, moveT: number | undefined;
    const schedule = (ms = everySec * 1000) => { window.clearTimeout(timer); timer = window.setTimeout(tick, ms); };
    async function tick() {
      if (stop) return;
      if (document.hidden) return schedule(5000);
      const a = viewArea(m!);
      if (demo) {
        last.current = a;
        setSt({ state: 'ok', ac: demoTraffic(Date.now()), fetchedAt: Date.now(), demo: true, area: a, capped: a.capped });
        return schedule();
      }
      setSt(s => ({ ...s, state: s.state === 'idle' ? 'loading' : s.state }));
      try {
        const r = await fetch(`/api/tracks?what=traffic&lat=${a.lat.toFixed(3)}&lon=${a.lon.toFixed(3)}&r=${a.r}`);
        if (stop) return;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = (await r.json()) as TrafficResult;
        last.current = j.area ?? a;
        if (j.retryAt) {
          const until = Date.parse(j.retryAt);
          setSt({ state: 'quota', ac: j.ac ?? [], retryAt: until, configured: j.configured, area: j.area, capped: a.capped, fetchedAt: j.fetchedAt ? Date.parse(j.fetchedAt) : undefined });
          return schedule(Math.min(Math.max(until - Date.now(), 60_000), 15 * 60_000));
        }
        if (j.error && !j.ac?.length) setSt({ state: 'error', ac: [], error: j.error, configured: j.configured, area: j.area, capped: a.capped });
        else setSt({ state: 'ok', ac: j.ac, fetchedAt: j.fetchedAt ? Date.parse(j.fetchedAt) : Date.now(), configured: j.configured, area: j.area, capped: a.capped, stale: j.stale, error: j.error, quotaLeft: j.quotaLeft });
      } catch (e) {
        if (stop) return;
        setSt(s => ({ ...s, state: 'error', error: e instanceof Error ? e.message : String(e) }));
      }
      schedule();
    }
    // a move asks again only when the view leaves the circle already fetched
    const onMove = () => {
      window.clearTimeout(moveT);
      moveT = window.setTimeout(() => {
        const a = viewArea(m), l = last.current;
        const inside = l && distBrg([l.lat, l.lon], [a.lat, a.lon]).nm + a.r <= l.r + 2;
        if (!inside) { window.clearTimeout(timer); tick(); }
      }, 1200);
    };
    const onVis = () => { if (!document.hidden) { window.clearTimeout(timer); tick(); } };
    m.on('moveend', onMove);
    document.addEventListener('visibilitychange', onVis);
    tick();
    return () => { stop = true; window.clearTimeout(timer); window.clearTimeout(moveT); m.off('moveend', onMove); document.removeEventListener('visibilitychange', onVis); };
  }, [on, mapReady, demo, everySec]); // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}

// ---------------------------------------------------------------- drawing

const PLANE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 1.6c.7 0 1.2.9 1.2 2v5.2l8.3 4.6v2.1l-8.3-2.5v4.7l2.3 1.7v1.7L12 20.2l-3.5 1v-1.7l2.3-1.7V13l-8.3 2.5v-2.1l8.3-4.6V3.6c0-1.1.5-2 1.2-2z"/></svg>';
export function drawTraffic(list: TrafficAc[], o: { alt: 'all' | 'high' | 'low'; ground: boolean }, t: T, lang: 'en' | 'fr', onPick?: (x: TrafficAc) => void): L.LayerGroup {
  const g = L.layerGroup();
  for (const x of filterTraffic(list, o)) {
    const band = altBand(x.a), em = emergencyOf(x);
    const label = `${x.c ?? x.h.toUpperCase()} ${altHundreds(x.a)}`.trim();
    const icon = L.divIcon({
      className: `ac ac-${band}${em ? ' ac-em' : ''}${x.src === 'mlat' ? ' ac-mlat' : ''}`,
      html: `<i data-ac="${esc(x.c ?? x.h)}" style="transform:rotate(${Math.round(x.trk ?? 0)}deg)">${PLANE}</i><span class="ac-l">${esc(label)}</span>`,
      iconSize: [20, 20], iconAnchor: [10, 10],
    });
    L.marker([x.lat, x.lon], { icon, keyboard: false, zIndexOffset: em ? 1000 : band === 'gnd' ? -500 : 0 })
      .bindTooltip(trafficTooltip(x, t, lang), { direction: 'top', offset: [0, -10], className: 'ac-tip' })
      .on('click', () => onPick?.(x))
      .addTo(g);
  }
  return g;
}
