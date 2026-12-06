// Map layer "Airport diagrams" (1.43): runways, taxiways, aprons and terminals of the monitored airports
// (OpenStreetMap), closures from the NOTAMs in red / amber, runways in use in blue. Drawn from zoom 11.
import L from 'leaflet';
import { admClosures, refsOf, runwayIn, runwaysOf, twyLabels, type AdmClosure, type AdmData } from '../../shared/aerodrome';
import type { AirportView } from '../derive';
import type { useT } from '../i18n';
import { admWhat } from './AdmDiagram';

export const ADM_MIN_ZOOM = 11;
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const ll = (c: number[]) => { const o: Array<[number, number]> = []; for (let i = 0; i + 1 < c.length; i += 2) o.push([c[i + 1], c[i]]); return o; };
const COL = { now: '#dc2626', later: '#f59e0b', restricted: '#f59e0b' } as const;

export function drawAdm(items: Array<{ v: AirportView; d: AdmData }>, zoom: number, now: number, t: ReturnType<typeof useT>): L.LayerGroup {
  const g = L.layerGroup();
  const r = L.canvas({ padding: 0.3 });
  for (const { v, d } of items) {
    const inUse = [...v.arr, ...v.dep].map(x => x.replace(/^0(?=\d)/, ''));
    // runways as drawn: untagged extensions take the colour and the name of their runway
    const rws = runwaysOf(d, v.ap?.runways), rwOf = new Map(rws.flatMap(r => r.ways.map(i => [i, r] as const)));
    d.ways.forEach((w, wi) => {
      const pts = ll(w.c);
      if (w.k === 'apron' || w.k === 'term') { if (w.area) L.polygon(pts, { renderer: r, stroke: false, fillColor: w.k === 'term' ? '#64748b' : '#94a3b8', fillOpacity: w.k === 'term' ? 0.45 : 0.3, interactive: false }).addTo(g); return; }
      if (w.k === 'rwy') {
        const rw = rwOf.get(wi);
        const used = rw ? runwayIn(rw, inUse) : refsOf(w).some(x => x.split('/').some(e => inUse.includes(e.replace(/^0(?=\d)/, ''))));
        const style = { renderer: r, color: used ? '#2563eb' : '#475569', weight: Math.max(4, zoom - 7), opacity: 0.95 };
        (w.area ? L.polygon(pts, { ...style, fillColor: style.color, fillOpacity: 0.9, weight: 1 }) : L.polyline(pts, { ...style, lineCap: 'butt' })).bindTooltip(`<b>${esc(v.icao)}</b> RWY ${esc(w.ref || rw?.name || '—')}${used ? ` · ${esc(t('adm.inUse'))}` : ''}`, { sticky: true }).addTo(g);
        return;
      }
      L.polyline(pts, { renderer: r, color: '#ca8a04', weight: w.k === 'tl' ? 1 : 2, opacity: 0.85, dashArray: w.k === 'tl' ? '3 3' : undefined })
        .bindTooltip(`<b>${esc(v.icao)}</b> ${w.k === 'tl' ? esc(t('adm.taxilane')) : 'TWY'} ${esc(w.ref || '—')}`, { sticky: true }).addTo(g);
    });
    const cl: AdmClosure[] = admClosures(d, v.movement, now, 24, v.ap?.runways);
    for (const c of cl) for (const ln of c.lines) {
      L.polyline(ll(ln), { renderer: r, color: COL[c.state], weight: c.kind === 'rwy' ? Math.max(7, zoom - 5) : 5, opacity: c.part === 'unplaced' ? 0.65 : 1, dashArray: c.state === 'later' ? '10 6' : c.state === 'restricted' ? '2 6' : undefined, className: 'adm-closure' })
        .bindTooltip(`<b>${esc(v.icao)} ${esc(admWhat(c, t))}</b> — ${esc(t(`adm.lg.${c.state}`))}<br><span class="mono small">${esc(c.notam)}: ${esc(c.text)}</span>`, { sticky: true, className: 'adm-tip' }).addTo(g);
    }
    if (zoom >= 12) for (const l of twyLabels(d)) {
      const st = cl.filter(c => c.kind === 'twy' && c.ref === l.ref).map(c => c.state);
      const cls = st.includes('now') ? 'closed now' : st.length ? 'closed' : '';
      L.marker([l.at[1], l.at[0]], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'adm-maplab', html: `<span class="${cls}">${esc(l.ref)}</span>`, iconSize: [0, 0] }) }).addTo(g);
    }
  }
  return g;
}
