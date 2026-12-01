// Arrival fixes ("bedposts") on the map: which fixes per airport come from the FAA AADC (live list, or the list read
// on 2026-12-01); positions come from public FAA data or from the user's own entry (typed from their CFS, kept in
// this browser). A fix with no known position is listed, never placed by guesswork.
import { useState } from 'react';
import L from 'leaflet';
import { AADC_FIXES_20261201, distNm, FIX_SOURCE_LABEL, fixCounts, isFixName, parseLatLon, placeFixes, type PlacedFix } from '../../shared/arrivalFixes';
import type { DemandAirport } from '../../shared/aadc';

export interface BedpostAirport { icao: string; ap: { lat: number; lon: number }; placed: PlacedFix[]; missing: string[]; counts: Record<string, number> | null; listFrom: 'live' | 'snapshot' }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Fix list and positions for each airport in scope that has arrival fixes. */
export function bedpostAirports(views: Array<{ icao: string; ap: { lat: number; lon: number } | null }>, demand: Record<string, { ok: boolean; data?: DemandAirport }> | null | undefined,
  user: Record<string, { lat: number; lon: number }>, live: boolean, now: number): BedpostAirport[] {
  const out: BedpostAirport[] = [];
  for (const v of views) {
    if (!v.ap) continue;
    const d = demand?.[v.icao]?.ok ? demand[v.icao].data : undefined;
    // live AADC list when the data is live; otherwise (demo, or no data yet) the list read on 2026-12-01
    const liveList = live && d ? d.fixes.filter(isFixName) : [];
    const names = liveList.length ? liveList : AADC_FIXES_20261201[v.icao] ?? [];
    if (!names.length) continue;
    const { placed, missing } = placeFixes(names, user);
    out.push({ icao: v.icao, ap: v.ap, placed, missing, counts: d ? fixCounts(d.buckets, now) : null, listFrom: liveList.length ? 'live' : 'snapshot' });
  }
  return out;
}

export function drawBedposts(items: BedpostAirport[], t: (k: string, v?: Record<string, string | number>) => string): L.LayerGroup {
  const g = L.layerGroup();
  for (const a of items) {
    for (const p of a.placed) {
      L.polyline([[p.lat, p.lon], [a.ap.lat, a.ap.lon]], { weight: 1, dashArray: '2 5', className: 'bp-line', interactive: false }).addTo(g);
      const n = a.counts ? a.counts[p.name] ?? 0 : null;
      const src = p.src === 'user' ? t('map.bp.srcUser') : FIX_SOURCE_LABEL[p.src];
      const tip = `<b>${esc(p.name)}</b> — ${t('map.bp.fixOf', { icao: a.icao })}<br>${n == null ? t('map.bp.noCount') : t('map.bp.next1h', { n })}<br><span class="muted">${t('map.bp.pos')}: ${esc(src)}</span>`;
      L.marker([p.lat, p.lon], {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="bp${p.src === 'user' ? ' user' : ''}" data-fix="${esc(p.name)}" data-icao="${a.icao}"><i></i><b>${esc(p.name)}</b>${n != null && n > 0 ? `<em>${n}</em>` : ''}</span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -8] }).addTo(g);
    }
  }
  return g;
}

/** Layer-panel block: what the layer shows, the fixes with no public position, and the user's own entries. */
export function BedpostsPanel({ items, user, setUser, t }: { items: BedpostAirport[]; user: Record<string, { lat: number; lon: number }>; setUser: (u: Record<string, { lat: number; lon: number }>) => void; t: (k: string, v?: Record<string, string | number>) => string }) {
  const [txt, setTxt] = useState<Record<string, string>>({});
  const [err, setErr] = useState<Record<string, string>>({});
  const save = (icao: string, ap: { lat: number; lon: number }, name: string) => {
    const p = parseLatLon(txt[name] ?? '');
    if (!p) { setErr({ ...err, [name]: t('map.bp.badPos') }); return; }
    const d = distNm(ap, p);
    if (d > 150) { setErr({ ...err, [name]: t('map.bp.far', { n: Math.round(d), icao }) }); return; }
    setErr({ ...err, [name]: '' });
    setUser({ ...user, [name]: p });
  };
  const missing = items.flatMap(a => a.missing.map(name => ({ name, icao: a.icao, ap: a.ap })));
  const mine = Object.entries(user).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="bp-panel small">
      <p className="muted">{t('map.bp.note')}</p>
      {items.some(a => a.listFrom === 'snapshot') && <p className="muted">{t('map.bp.snapshot')}</p>}
      {missing.length > 0 && <>
        <p><b>{t('map.bp.missing')}</b></p>
        {missing.map(m => (
          <form key={m.name} className="bp-entry" data-fix={m.name} onSubmit={e => { e.preventDefault(); save(m.icao, m.ap, m.name); }}>
            <span className="mono">{m.name}</span> <span className="muted">{m.icao}</span>
            <input value={txt[m.name] ?? ''} onChange={e => setTxt({ ...txt, [m.name]: e.target.value })} placeholder="N dd mm ss W ddd mm ss" aria-label={`${m.name} — ${t('map.bp.pos')}`} />
            <button className="btn btn-sm" type="submit">{t('map.bp.save')}</button>
            {err[m.name] && <span className="bp-err" role="alert">{err[m.name]}</span>}
          </form>
        ))}
      </>}
      {mine.length > 0 && <>
        <p><b>{t('map.bp.mine')}</b></p>
        <ul className="bp-mine">
          {mine.map(([name, p]) => (
            <li key={name} data-fix={name}><span className="mono">{name}</span> {p.lat.toFixed(4)}, {p.lon.toFixed(4)} <button className="btn btn-sm btn-quiet" onClick={() => { const u = { ...user }; delete u[name]; setUser(u); }}>{t('map.bp.remove')}</button></li>
          ))}
        </ul>
      </>}
    </div>
  );
}
