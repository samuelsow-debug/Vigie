// STARs and approaches from the NOC's chart readings (served behind the passcode; see server/privateData.ts).
// STAR routes are drawn for the arrival runways in use (ATIS) unless "all" is chosen; approaches the same way.
// Each STAR and each runway's approaches can be unticked in the layer panel (ProcPanel).
import L from 'leaflet';
import { restrictionAt, restrictionText, selectProcedures, trackEnd, withoutHidden, type AirportProcedures, type LatLon } from '../../shared/procedures';
import type { AirportView } from '../derive';

type T = (k: string, v?: Record<string, string | number>) => string;
/** `off`: the STARs and runway approaches the user unticked (keys from procKey). */
export interface ProcOpts { all: boolean; stars: boolean; iaps: boolean; off: string[] }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function drawProcedures(data: Record<string, AirportProcedures>, views: AirportView[], o: ProcOpts, t: T, lang: 'en' | 'fr'): L.LayerGroup {
  const g = L.layerGroup();
  for (const v of views) {
    const p = data[v.icao];
    if (!p || !v.ap) continue;
    const sel = withoutHidden(selectProcedures(p, v.arr, o.all), v.icao, o.off);
    const pos = (n: string): LatLon | null => p.wpts[n] ?? null;
    // one marker per point, with every line that uses it
    const pts = new Map<string, { roles: string[]; iap: boolean }>();
    const note = (n: string, line: string, iap = false) => { const x = pts.get(n) ?? { roles: [], iap: false }; if (!x.roles.includes(line)) x.roles.push(line); x.iap ||= iap; pts.set(n, x); };
    const poly = (names: string[]) => names.map(pos).filter((q): q is LatLon => q != null);

    if (o.stars) for (const { star, routes } of sel.stars) {
      const head = `<b>${esc(star.name)}</b> <span class="muted">(${esc(star.code)})</span>`;
      for (const tr of star.trans) {
        L.polyline(poly(tr.pts), { weight: 1.6, className: 'pr-star trans', dashArray: '1 0' }).bindTooltip(`${head}<br>${t('map.pr.trans', { name: esc(tr.name) })}`, { sticky: true }).addTo(g);
        for (const n of tr.pts) note(n, `${star.name}${star.restr[n] ? ': ' + restrictionText(star.restr[n], lang) : ''}`);
      }
      for (const r of routes) {
        const line = poly(r.pts);
        L.polyline(line, { weight: 2.4, className: 'pr-star' }).bindTooltip(`${head}<br>${t('map.pr.rwys', { rwys: r.rwys.join(', ') })}`, { sticky: true }).addTo(g);
        if (r.trk != null && line.length) {
          const last = line[line.length - 1];
          L.polyline([last, trackEnd(last, r.trk, p.var)], { weight: 2, className: 'pr-star open', dashArray: '2 6' })
            .bindTooltip(`${head}<br>${t('map.pr.trk', { trk: String(r.trk).padStart(3, '0'), rwys: r.rwys.join(', ') })}`, { sticky: true }).addTo(g);
        }
        for (const n of r.pts) { const rs = restrictionAt(star, n, r); note(n, `${star.name} (${r.rwys.join(', ')})${rs ? ': ' + restrictionText(rs, lang) : ''}`); }
      }
    }

    if (o.iaps) for (const iap of sel.iaps) {
      const end = v.ap.runways.flatMap(rw => rw.ends).find(e => e.id === iap.rwy);
      if (!end || end.lat == null || end.lon == null) continue;
      const line = [...poly(iap.fixes.map(f => f.n)), [end.lat, end.lon] as LatLon];
      const missed = [...new Set(iap.procs.map(x => x.missed))];
      const tip = `<b>${t('map.pr.iapTo', { icao: v.icao, rwy: iap.rwy })}</b> — ${String(iap.crs).padStart(3, '0')}°<br>${iap.procs.map(x => esc(x.name)).join('<br>')}`
        + `<br><span class="muted">${t('map.pr.missed')}:</span> ${missed.map(esc).join('<br>— ')}`;
      L.polyline(line, { weight: 2.6, className: 'pr-iap' }).bindTooltip(tip, { sticky: true }).addTo(g);
      for (const f of iap.fixes) note(f.n, `${t(`map.pr.role.${f.role}`)} ${iap.rwy}: ${restrictionText(f.alt, lang)}`, true);
    }

    for (const [n, info] of pts) {
      const q = pos(n);
      if (!q) continue;
      const computed = p.computed.includes(n);
      const tip = `<b>${esc(n)}</b>${computed ? ` <span class="muted">(${t('map.pr.computed')})</span>` : ''}<br>${info.roles.map(esc).join('<br>')}`;
      L.marker(q, {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="pw${info.iap ? ' iap' : ''}" data-pw="${esc(n)}" data-icao="${v.icao}"><i></i><b>${esc(n)}</b></span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -6] }).addTo(g);
    }
  }
  return g;
}
