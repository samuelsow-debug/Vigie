// Map layer "Airport diagrams" (1.43; 1.57: pavement to scale and a sign on every named taxiway): runways, taxiways,
// taxilanes, aprons, buildings, stands and holding positions of the monitored airports (OpenStreetMap), closures
// from the NOTAMs in plain colour (red now, amber within 24 h, amber edges for a restricted stretch — no stripes),
// runways in use in blue. Drawn from zoom 11; names from zoom 12, as signs once close enough.
import L from 'leaflet';
import { ADM_WIDTH, admClosures, inRing, refsOf, runwayIn, runwayNamed, runwaysOf, type AdmClosure, type AdmData, type AdmWay } from '../../shared/aerodrome';
import { admLabels, admProj } from '../../shared/admDraw';
import type { AirportView } from '../derive';
import type { useT } from '../i18n';
import { admWhat } from './AdmDiagram';

export const ADM_MIN_ZOOM = 11;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const ll = (c: number[]) => { const o: Array<[number, number]> = []; for (let i = 0; i + 1 < c.length; i += 2) o.push([c[i + 1], c[i]]); return o; };
const rings = (w: AdmWay) => [ll(w.c), ...(w.h ?? []).map(ll)];
const COL = { now: '#dc2626', later: '#f59e0b', restricted: '#f59e0b' } as const;
/** Drawing order of the closures: the ones in force now last, on top. */
const RANK = { restricted: 0, later: 1, now: 2 } as const;
/** Names are drawn as signs from this scale (metres per pixel), as plain small names from further away. */
const SIGN_SCALE = 10;
/** Web-Mercator metres per pixel at a zoom and latitude. */
export const mapScale = (zoom: number, lat: number) => (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (256 * 2 ** zoom);

export function drawAdm(items: Array<{ v: AirportView; d: AdmData }>, zoom: number, now: number, t: ReturnType<typeof useT>): L.LayerGroup {
  const g = L.layerGroup();
  const r = L.canvas({ padding: 0.3 });
  for (const { v, d } of items) {
    const lat0 = v.ap?.lat ?? d.ways[0]?.c[1] ?? 0, lon0 = v.ap?.lon ?? d.ways[0]?.c[0] ?? 0, u = mapScale(zoom, lat0);
    const px = (m: number, min: number) => Math.max(min, m / u);
    const inUse = [...v.arr, ...v.dep].map(x => x.replace(/^0(?=\d)/, ''));
    // runways as drawn: untagged extensions take the colour and the name of their runway
    const rws = runwaysOf(d, v.ap?.runways), rwOf = new Map(rws.flatMap(r => r.ways.map(i => [i, r] as const)));
    const quiet = { renderer: r, interactive: false } as const;
    const fill = (k: AdmWay['k'], color: string, opacity: number, edge?: string) => {
      const ws = d.ways.filter(w => w.k === k && w.area && w.c.length >= 6);
      if (ws.length) L.polygon(ws.map(rings), { ...quiet, stroke: !!edge, color: edge, weight: 1, fillColor: color, fillOpacity: opacity }).addTo(g);
    };
    // closures in plain colour, no stripes: a restricted stretch keeps its pavement and gets amber edges (drawn
    // right after the pavement, under the centrelines); the others are laid over at the end, the red ones last
    const cl: AdmClosure[] = admClosures(d, v.movement, now, 24, v.ap?.runways).sort((a, b) => RANK[a.state] - RANK[b.state]);
    const tip = (c: AdmClosure) => `<b>${esc(v.icao)} ${esc(admWhat(c, t))}</b> — ${esc(t(`adm.lg.${c.state}`))}<br><span class="mono small">${esc(c.notam)}: ${esc(c.text)}</span>`;
    const wide = (c: AdmClosure) => (c.kind === 'rwy' ? px(ADM_WIDTH.rwy, Math.max(7, zoom - 5)) : px(ADM_WIDTH.twy, 5));
    const edged = (kind: AdmClosure['kind']) => {
      for (const c of cl) if (c.state === 'restricted' && c.kind === kind) for (const ln of c.lines) {
        const rw = kind === 'rwy' ? runwayNamed(rws, c.ref) : null, cap = kind === 'rwy' ? 'butt' : 'round';
        L.polyline(ll(ln), { renderer: r, color: COL.restricted, weight: wide(c) + 2 * Math.max(2.5, (kind === 'rwy' ? 9 : 6) / u), opacity: c.part === 'unplaced' ? 0.6 : 1, lineCap: cap, className: 'adm-closure' })
          .bindTooltip(tip(c), { sticky: true, className: 'adm-tip' }).addTo(g);
        L.polyline(ll(ln), { ...quiet, color: kind === 'rwy' ? (rw && runwayIn(rw, inUse) ? '#2563eb' : '#3f4a5a') : '#64748b', weight: wide(c), opacity: 1, lineCap: cap }).addTo(g);
      }
    };
    // ground first: aprons, pavement mapped as areas, then the taxilanes and taxiways at their width
    fill('apron', '#94a3b8', 0.32);
    fill('pave', '#7b8a9b', 0.6);
    fill('stop', '#94a3b8', 0.5);
    d.ways.forEach(w => {
      if ((w.k !== 'twy' && w.k !== 'tl') || w.area || w.c.length < 4) return;
      const lane = w.k === 'tl';
      L.polyline(ll(w.c), { renderer: r, color: lane ? '#94a3b8' : '#64748b', weight: px(w.w ?? ADM_WIDTH[w.k], lane ? 1.2 : 2), opacity: 0.95, lineCap: 'round', lineJoin: 'round' })
        .bindTooltip(`<b>${esc(v.icao)}</b> ${lane ? esc(t('adm.taxilane')) : 'TWY'} ${esc(w.ref || w.name || '—')}${w.x === 'a' ? ` · ${esc(t('adm.byHand'))}` : ''}`, { sticky: true }).addTo(g);
    });
    edged('twy');
    // yellow centrelines once the pavement is wide enough to carry them
    if (ADM_WIDTH.twy / u >= 5) {
      const cl = d.ways.filter(w => (w.k === 'twy' || w.k === 'tl') && !w.area && w.c.length >= 4).map(w => ll(w.c));
      if (cl.length) L.polyline(cl, { ...quiet, color: '#eab308', weight: 1, opacity: 0.9 }).addTo(g);
      const st = d.ways.filter(w => w.k === 'stand' && w.c.length >= 4).map(w => ll(w.c));
      if (st.length && u <= 2.6) L.polyline(st, { ...quiet, color: '#eab308', weight: 1, opacity: 0.55 }).addTo(g);
      const holds = d.ways.filter(w => w.k === 'hold' && w.c.length >= 4).map(w => ll(w.c));
      if (holds.length && u <= 3.4) { L.polyline(holds, { ...quiet, color: '#10191c', weight: 4.5, lineCap: 'butt' }).addTo(g); L.polyline(holds, { ...quiet, color: '#ffd84a', weight: 2, lineCap: 'butt' }).addTo(g); }
    }
    [true, false].forEach(area => d.ways.forEach((w, wi) => {
      if (w.k !== 'rwy' || !!w.area !== area || w.c.length < 4) return;
      // a runway also mapped as an area (its exact pavement) follows the runway whose middle it holds
      const rw = rwOf.get(wi) ?? (w.area ? rws.find(x => inRing((x.ends[0][0] + x.ends[1][0]) / 2, (x.ends[0][1] + x.ends[1][1]) / 2, w.c)) : undefined);
      const used = rw ? runwayIn(rw, inUse) : refsOf(w).some(x => x.split('/').some(e => inUse.includes(e.replace(/^0(?=\d)/, ''))));
      const style = { renderer: r, color: used ? '#2563eb' : '#3f4a5a', opacity: 0.96 };
      (w.area ? L.polygon(rings(w), { ...style, fillColor: style.color, fillOpacity: 0.9, weight: 1 }) : L.polyline(ll(w.c), { ...style, weight: px(w.w ?? ADM_WIDTH.rwy, Math.max(4, zoom - 7)), lineCap: 'butt' }))
        .bindTooltip(`<b>${esc(v.icao)}</b> RWY ${esc(w.ref || rw?.name || '—')}${used ? ` · ${esc(t('adm.inUse'))}` : ''}`, { sticky: true }).addTo(g);
    }));
    edged('rwy');
    for (const w of d.ways) {
      if ((w.k !== 'term' && w.k !== 'bldg') || !w.area || w.c.length < 6) continue;
      const b = L.polygon(rings(w), { renderer: r, color: '#4a598a', weight: 1, fillColor: w.k === 'term' ? '#6878a8' : '#8c99bd', fillOpacity: 0.85, interactive: !!w.name });
      if (w.name) b.bindTooltip(`<b>${esc(v.icao)}</b> ${esc(w.name)}`, { sticky: true });
      b.addTo(g);
    }
    fill('heli', '#94a3b8', 0.7, '#eab308');
    for (const c of cl) if (c.state !== 'restricted') for (const ln of c.lines) {
      L.polyline(ll(ln), { renderer: r, color: COL[c.state], weight: wide(c), opacity: c.part === 'unplaced' ? 0.6 : 0.9, lineCap: c.kind === 'rwy' ? 'butt' : 'round', className: 'adm-closure' })
        .bindTooltip(tip(c), { sticky: true, className: 'adm-tip' }).addTo(g);
    }
    // taxiway names from zoom 12, as many as fit at this scale without touching one another: plain small names
    // from afar, the signs of the diagram once close enough, with stand and gate numbers closer still (the runway
    // ends are named by the "Runways and centrelines" layer)
    if (zoom >= 12) {
      const p = admProj(lat0, lon0), signs = u <= SIGN_SCALE;
      for (const l of admLabels(d, p, u, rws, { small: !signs, ends: false, leaders: false })) {
        if (l.kind === 'area' || l.kind === 'lane') continue;
        const st = l.kind === 'twy' || l.kind === 'tl' ? cl.filter(c => c.kind === 'twy' && c.ref === l.text).map(c => c.state) : [];
        const cls = l.kind === 'stand' || l.kind === 'gate' ? 'num' : `${signs ? 'sign' : ''}${st.includes('now') ? ' closed now' : st.length ? ' closed' : ''}`.trim();
        L.marker([p.lat(l.y), p.lon(l.x)], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'adm-maplab', html: `<span class="${cls}">${esc(l.text)}</span>`, iconSize: [0, 0] }) }).addTo(g);
      }
    }
  }
  return g;
}
