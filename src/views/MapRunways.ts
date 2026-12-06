// Runways and extended centrelines. Geometry: the bundled threshold data (OurAirports, public domain, community
// maintained — not an official source), which can be tens of metres off; when the airport diagram (OpenStreetMap)
// of the airport is loaded, the runway is drawn from it instead (1.44.1), so the runway, its centreline and the
// closures painted on the diagram line up. Arrival runways in use (ATIS) get a longer, highlighted centreline.
import L from 'leaflet';
import { alignedEnds, runwaysOf, type AdmData } from '../../shared/aerodrome';
import { centreline, destination, type LatLon } from '../../shared/procedures';
import type { AirportView } from '../derive';

type T = (k: string, v?: Record<string, string | number>) => string;
export const CENTRELINE_NM = 10;
export const CENTRELINE_IN_USE_NM = 15;

/**
 * adm: diagram data of the airports at hand, and the airports whose diagram is on the map right now (their runway
 * body is the diagram's own, drawn with the closures, so only the centrelines and designators are added here).
 */
export function drawRunways(views: AirportView[], t: T, adm?: { data: Record<string, AdmData>; drawn: Set<string> }): L.LayerGroup {
  const g = L.layerGroup();
  for (const v of views) {
    const ap = v.ap;
    if (!ap?.runways?.length) continue;
    const d = adm?.data[v.icao];
    const rs = d?.ways.length ? runwaysOf(d, ap.runways) : [];
    for (const rw of ap.runways) {
      const [a0, b0] = rw.ends;
      if (!a0 || !b0 || a0.lat == null || a0.lon == null || b0.lat == null || b0.lon == null) continue;
      const al = rs.length ? alignedEnds(rs, a0, b0) : null;
      const [a, b] = al ?? [a0, b0];
      const used = [a.id, b.id].some(id => v.arr.includes(id) || v.dep.includes(id));
      if (!(al && adm?.drawn.has(v.icao))) L.polyline([[a.lat!, a.lon!], [b.lat!, b.lon!]], { weight: used ? 6 : 5, className: `rw-body${used ? ' used' : ''} rwb-${v.icao}-${a.id}`, interactive: false }).addTo(g);
      for (const e of [a, b]) {
        if (e.lat == null || e.lon == null || e.hdgTrue == null) continue;
        const arr = v.arr.includes(e.id);
        const nm = arr ? CENTRELINE_IN_USE_NM : CENTRELINE_NM;
        const c = centreline([e.lat, e.lon] as LatLon, e.hdgTrue, nm);
        const cls = `rw-cl${arr ? ' arr' : ''}${al ? ' osm' : ''}`;
        const tip = `<b>${v.icao} ${e.id}</b> — ${t('map.rw.cl', { n: nm })}${arr ? `<br>${t('map.rw.arrInUse')}` : ''}<br><span class="muted">${t(al ? 'map.rw.srcOsm' : 'map.rw.src')}</span>`;
        L.polyline(c.line, { weight: arr ? 2 : 1.4, dashArray: '6 5', className: `${cls} rwcl-${v.icao}-${e.id}` }).bindTooltip(tip, { sticky: true }).addTo(g);
        for (const tk of c.ticks) L.polyline(tk, { weight: arr ? 1.6 : 1.1, className: cls, interactive: false }).addTo(g);
        // label 1 NM out, pushed to the side of its runway for parallels (L to the left of the landing direction, R right)
        const side = /L$/.test(e.id) ? -90 : /R$/.test(e.id) ? 90 : 0;
        const at1 = destination([e.lat, e.lon], (e.hdgTrue + 180) % 360, 1.2);
        L.marker(side ? destination(at1, (e.hdgTrue + side + 360) % 360, 0.45) : at1, {
          keyboard: false, interactive: false,
          icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="rw-id${arr ? ' arr' : ''}" data-rw="${v.icao}-${e.id}">${e.id}</span>` }),
        }).addTo(g);
      }
    }
  }
  return g;
}
