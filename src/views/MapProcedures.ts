// SIDs, STARs and approaches from the NOC's chart readings (served behind the passcode; see server/privateData.ts).
// STAR routes are drawn for the arrival runways in use (ATIS) unless "all" is chosen; approaches the same way. SID
// routes are drawn for the departure runways in use (else every runway in use), from the fix the radar vectors lead
// to, with the initial climb from the runway end drawn short and schematic. Each SID, STAR and runway's approaches can
// be unticked in the layer panel (ProcPanel).
import L from 'leaflet';
import { initialClimb, restrictionAt, restrictionText, selectProcedures, selectSids, trackEnd, withoutHidden, type AirportProcedures, type LatLon, type SidAcft, type SidRwy } from '../../shared/procedures';
import type { AirportView } from '../derive';

type T = (k: string, v?: Record<string, string | number>) => string;
/** `off`: the SIDs, STARs and runway approaches the user unticked (keys from procKey). */
export interface ProcOpts { all: boolean; stars: boolean; iaps: boolean; sids: boolean; sidAcft: SidAcft; off: string[] }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function drawProcedures(data: Record<string, AirportProcedures>, views: AirportView[], o: ProcOpts, t: T, lang: 'en' | 'fr'): L.LayerGroup {
  const g = L.layerGroup();
  for (const v of views) {
    const p = data[v.icao];
    if (!p || !v.ap) continue;
    const sel = withoutHidden(selectProcedures(p, v.arr, o.all), v.icao, o.off);
    const pos = (n: string): LatLon | null => p.wpts[n] ?? null;
    // one marker per point, with every line that uses it
    const pts = new Map<string, { roles: string[]; iap: boolean; arr: boolean }>();
    const note = (n: string, line: string, iap = false, arr = true) => {
      const x = pts.get(n) ?? { roles: [], iap: false, arr: false };
      if (!x.roles.includes(line)) x.roles.push(line);
      x.iap ||= iap; x.arr ||= arr; pts.set(n, x);
    };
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

    if (o.sids && p.sids?.length) {
      const dep = v.dep.length ? v.dep : v.inUse;
      const climbs = new Map<string, SidRwy>();
      for (const { sid, routes } of selectSids(p, v.icao, dep, o.all, o.sidAcft, o.off)) {
        const acft = sid.acft ? ` · ${t(`map.pr.acft.${sid.acft}`)}` : '';
        const head = `<b>${esc(sid.name)}</b> <span class="muted">(${esc(sid.code)})${acft}</span>`
          + (sid.climb ? `<br>${t('map.pr.maintain', { alt: sid.climb.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA') })}` : '');
        const pt = (n: string) => `${sid.name}${sid.restr[n] ? ': ' + restrictionText(sid.restr[n], lang) : ''}${sid.ptNotes?.[n] ? ' — ' + sid.ptNotes[n] : ''}`;
        for (const tr of sid.trans) {
          L.polyline(poly(tr.pts), { weight: 1.4, className: 'pr-sid trans' }).bindTooltip(`${head}<br>${t('map.pr.trans', { name: esc(tr.name) })}`, { sticky: true }).addTo(g);
          for (const n of tr.pts) note(n, pt(n), false, false);
        }
        for (const r of routes) {
          const tip = `${head}<br>${t('map.pr.sidVec', { rwys: r.rwys.join(', '), fix: r.pts[0] })}`;
          if (r.pts.length > 1) L.polyline(poly(r.pts), { weight: 2.2, className: 'pr-sid' }).bindTooltip(tip, { sticky: true }).addTo(g);
          note(r.pts[0], t('map.pr.vecHere', { sid: sid.name, rwys: r.rwys.join(', ') }), false, false);
          for (const n of r.pts) note(n, pt(n), false, false);
          for (const rw of r.rwys) {
            const c = sid.rwys.find(x => x.rwy === rw);
            if (c && !climbs.has(rw) && (o.all || !dep.length || dep.includes(rw))) climbs.set(rw, c);
          }
        }
      }
      // initial climb from each departure runway drawn (the same on every RNAV SID at an airport)
      for (const [rw, c] of climbs) {
        const run = v.ap.runways.find(x => x.ends.some(e => e.id === rw));
        const far = run?.ends.find(e => e.id !== rw);
        if (!far || far.lat == null || far.lon == null) continue;
        const line = initialClimb([far.lat, far.lon], c, p.var);
        if (!line.length) continue;
        const h3 = (n?: number) => String(n ?? '').padStart(3, '0');
        const fmt = (n?: number) => (n ?? 0).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA');
        const after = c.turn ? t('map.pr.turn', { dir: t(`map.pr.dir.${c.turn}`), hdg: h3(c.hdg2) }) : t('map.pr.keep', { hdg: h3(c.hdg2) });
        const grad = c.grad ? `<br>${t('map.pr.grad', { g: c.grad[0], alt: fmt(c.grad[1]) })}` : '';
        L.polyline(line, { weight: 2, className: 'pr-sid hdg', dashArray: '3 5' })
          .bindTooltip(`<b>${t('map.pr.depRwy', { icao: v.icao, rwy: rw })}</b><br>${t('map.pr.initial', { hdg: h3(c.hdg), to: fmt(c.to), after })}${grad}<br><span class="muted">${t('map.pr.schematic')}</span>`, { sticky: true })
          .addTo(g);
      }
    }

    for (const [n, info] of pts) {
      const q = pos(n);
      if (!q) continue;
      const computed = p.computed.includes(n);
      // a bare procedure name adds nothing when a fuller line for the same procedure is there
      const roles = info.roles.filter(r => !info.roles.some(o => o !== r && (o.startsWith(r + ' ') || o.startsWith(r + ':'))));
      const tip = `<b>${esc(n)}</b>${computed ? ` <span class="muted">(${t('map.pr.computed')})</span>` : ''}<br>${roles.map(esc).join('<br>')}`;
      L.marker(q, {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="pw${info.iap ? ' iap' : !info.arr ? ' sid' : ''}" data-pw="${esc(n)}" data-icao="${v.icao}"><i></i><b>${esc(n)}</b></span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -6] }).addTo(g);
    }
  }
  return g;
}
