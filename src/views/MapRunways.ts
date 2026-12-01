// Runways and extended centrelines. Geometry: the bundled threshold data (OurAirports, public domain, community
// maintained — not an official source). Arrival runways in use (ATIS) get a longer, highlighted centreline.
import L from 'leaflet';
import { centreline, destination, type LatLon } from '../../shared/procedures';
import type { AirportView } from '../derive';

type T = (k: string, v?: Record<string, string | number>) => string;
export const CENTRELINE_NM = 10;
export const CENTRELINE_IN_USE_NM = 15;

export function drawRunways(views: AirportView[], t: T): L.LayerGroup {
  const g = L.layerGroup();
  for (const v of views) {
    const ap = v.ap;
    if (!ap?.runways?.length) continue;
    for (const rw of ap.runways) {
      const [a, b] = rw.ends;
      if (!a || !b || a.lat == null || a.lon == null || b.lat == null || b.lon == null) continue;
      const used = [a.id, b.id].some(id => v.arr.includes(id) || v.dep.includes(id));
      L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { weight: used ? 6 : 5, className: `rw-body${used ? ' used' : ''}`, interactive: false }).addTo(g);
      for (const e of rw.ends) {
        if (e.lat == null || e.lon == null || e.hdgTrue == null) continue;
        const arr = v.arr.includes(e.id);
        const nm = arr ? CENTRELINE_IN_USE_NM : CENTRELINE_NM;
        const c = centreline([e.lat, e.lon] as LatLon, e.hdgTrue, nm);
        const cls = `rw-cl${arr ? ' arr' : ''}`;
        const tip = `<b>${v.icao} ${e.id}</b> — ${t('map.rw.cl', { n: nm })}${arr ? `<br>${t('map.rw.arrInUse')}` : ''}<br><span class="muted">${t('map.rw.src')}</span>`;
        L.polyline(c.line, { weight: arr ? 2 : 1.4, dashArray: '6 5', className: cls }).bindTooltip(tip, { sticky: true }).addTo(g);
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
