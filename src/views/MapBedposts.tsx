// Arrival fixes ("bedposts") on the map. Which fixes: the user's own list for an airport, else the NOC bedposts
// (CYYZ, CYUL), else the FAA AADC list. Positions come from public FAA data or from the user's own entries (typed or
// pasted from their CFS, kept in this browser). A fix with no known position is listed, never placed by guesswork.
import { useState } from 'react';
import L from 'leaflet';
import { bedpostList, distNm, FIX_SOURCE_LABEL, fixCounts, isFixName, parseNameList, parsePositionLines, placeFixes, type Bedpost, type ListSource, type PlacedFix } from '../../shared/arrivalFixes';
import type { DemandAirport } from '../../shared/aadc';

type T = (k: string, v?: Record<string, string | number>) => string;
type Pos = Record<string, { lat: number; lon: number }>;
export interface BedpostAirport {
  icao: string; ap: { lat: number; lon: number }; list: Bedpost[]; from: ListSource;
  placed: Array<PlacedFix & Bedpost>; missing: string[];
  counts: Record<string, number> | null; aadcFixes: string[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function bedpostAirports(views: Array<{ icao: string; ap: { lat: number; lon: number } | null }>, demand: Record<string, { ok: boolean; data?: DemandAirport }> | null | undefined,
  userPos: Pos, userLists: Record<string, string[]>, live: boolean, now: number): BedpostAirport[] {
  const out: BedpostAirport[] = [];
  for (const v of views) {
    if (!v.ap) continue;
    const d = demand?.[v.icao]?.ok ? demand[v.icao].data : undefined;
    const aadcFixes = d ? d.fixes.filter(isFixName) : [];
    const bl = bedpostList(v.icao, userLists, live ? aadcFixes : null);
    if (!bl) continue;
    const { placed, missing } = placeFixes(bl.list.map(b => b.name), userPos);
    out.push({
      icao: v.icao, ap: v.ap, list: bl.list, from: bl.from, missing, aadcFixes,
      placed: placed.map(p => ({ ...bl.list.find(b => b.name === p.name)!, ...p })),
      counts: d ? fixCounts(d.buckets, now) : null,
    });
  }
  return out;
}

export function drawBedposts(items: BedpostAirport[], t: T): L.LayerGroup {
  const g = L.layerGroup();
  for (const a of items) {
    for (const p of a.placed) {
      L.polyline([[p.lat, p.lon], [a.ap.lat, a.ap.lon]], { weight: 1, dashArray: '2 5', className: 'bp-line', interactive: false }).addTo(g);
      // AADC counts arrivals only over its own fixes for the airport; other bedposts get no number
      const counted = a.counts != null && a.aadcFixes.includes(p.name);
      const n = counted ? a.counts![p.name] ?? 0 : null;
      const src = p.src === 'user' ? t('map.bp.srcUser') : FIX_SOURCE_LABEL[p.src];
      const what = [p.spoken && p.spoken !== p.name ? `“${esc(p.spoken)}”` : '', p.dir ? t(`map.bp.dir.${p.dir}`) : ''].filter(Boolean).join(' · ');
      const count = a.counts == null ? t('map.bp.noCount') : counted ? t('map.bp.next1h', { n: n! }) : t('map.bp.notAadc');
      const tip = `<b>${esc(p.name)}</b> — ${t('map.bp.fixOf', { icao: a.icao })}${what ? `<br>${what}` : ''}<br>${count}<br><span class="muted">${t('map.bp.pos')}: ${esc(src)}</span>`;
      L.marker([p.lat, p.lon], {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="bp${p.src === 'user' ? ' user' : ''}" data-fix="${esc(p.name)}" data-icao="${a.icao}"><i></i><b>${esc(p.name)}</b>${n != null && n > 0 ? `<em>${n}</em>` : ''}</span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -8] }).addTo(g);
    }
  }
  return g;
}

/** Layer-panel block: lists per airport (editable), the fixes with no public position, and pasting positions. */
export function BedpostsPanel({ items, userPos, setUserPos, userLists, setUserLists, t }: {
  items: BedpostAirport[]; userPos: Pos; setUserPos: (u: Pos) => void; userLists: Record<string, string[]>; setUserLists: (u: Record<string, string[]>) => void; t: T;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const [listTxt, setListTxt] = useState('');
  const [listErr, setListErr] = useState('');
  const [paste, setPaste] = useState('');
  const [pasteMsg, setPasteMsg] = useState<{ ok: string[]; bad: string[] } | null>(null);

  const saveList = (icao: string) => {
    const { names, bad } = parseNameList(listTxt);
    if (bad.length || !names.length) { setListErr(t('map.bp.badList', { bad: bad.join(' ') || '—' })); return; }
    setUserLists({ ...userLists, [icao]: names });
    setEdit(null); setListErr('');
  };
  const resetList = (icao: string) => { const u = { ...userLists }; delete u[icao]; setUserLists(u); setEdit(null); setListErr(''); };

  const place = () => {
    const { ok, bad } = parsePositionLines(paste);
    const owners = (name: string) => items.filter(a => a.list.some(b => b.name === name));
    const next = { ...userPos }, done: string[] = [], refused = [...bad];
    for (const p of ok) {
      const own = owners(p.name);
      if (!own.length) { refused.push(`${p.name}: ${t('map.bp.notInLists')}`); continue; }
      const near = own.find(a => distNm(a.ap, p) <= 150);
      if (!near) { refused.push(`${p.name}: ${t('map.bp.far', { n: Math.round(distNm(own[0].ap, p)), icao: own[0].icao })}`); continue; }
      next[p.name] = { lat: p.lat, lon: p.lon };
      done.push(p.name);
    }
    if (done.length) setUserPos(next);
    setPasteMsg({ ok: done, bad: refused });
    if (!refused.length) setPaste('');
  };

  const missing = items.flatMap(a => a.missing.map(name => ({ name, icao: a.icao })));
  const mine = Object.entries(userPos).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="bp-panel small">
      <p className="muted">{t('map.bp.note')}</p>
      <ul className="bp-lists">
        {items.map(a => (
          <li key={a.icao} data-icao={a.icao}>
            <div className="bp-lh">
              <b className="mono">{a.icao}</b> <span className="muted">{a.list.length} · {t(`map.bp.from.${a.from}`)}</span>
              {edit !== a.icao && <button className="btn btn-sm btn-quiet" onClick={() => { setEdit(a.icao); setListTxt(a.list.map(b => b.name).join(' ')); setListErr(''); }}>{t('map.bp.edit')}</button>}
              {a.from === 'user' && edit !== a.icao && <button className="btn btn-sm btn-quiet" onClick={() => resetList(a.icao)}>{t('map.bp.reset')}</button>}
            </div>
            {edit === a.icao
              ? <form className="bp-entry" onSubmit={e => { e.preventDefault(); saveList(a.icao); }}>
                  <input value={listTxt} onChange={e => setListTxt(e.target.value)} aria-label={`${a.icao} — ${t('map.bp.edit')}`} />
                  <button className="btn btn-sm" type="submit">{t('map.bp.saveList')}</button>
                  <button className="btn btn-sm btn-quiet" type="button" onClick={() => { setEdit(null); setListErr(''); }}>{t('map.bp.cancel')}</button>
                  {listErr && <span className="bp-err" role="alert">{listErr}</span>}
                </form>
              : <div className="bp-names mono">{a.list.map(b => <span key={b.name} className={a.missing.includes(b.name) ? 'nopos' : ''}>{b.name}</span>)}</div>}
          </li>
        ))}
      </ul>
      {missing.length > 0 && <>
        <p><b>{t('map.bp.missing', { n: missing.length })}</b> <span className="mono bp-miss">{missing.map(m => m.name).join(' ')}</span></p>
        <textarea className="bp-paste" rows={4} value={paste} onChange={e => setPaste(e.target.value)} placeholder={t('map.bp.pastePh')} aria-label={t('map.bp.pasteLbl')} />
        <button className="btn btn-sm" onClick={place} disabled={!paste.trim()}>{t('map.bp.place')}</button>
      </>}
      {pasteMsg && <div className="bp-result" role="status">
        {pasteMsg.ok.length > 0 && <p>{t('map.bp.placed', { names: pasteMsg.ok.join(' ') })}</p>}
        {pasteMsg.bad.map((b, i) => <p key={i} className="bp-err">{t('map.bp.notRead')}: {b}</p>)}
        {pasteMsg.bad.length > 0 && <p className="muted">{t('map.bp.formats')}</p>}
      </div>}
      {mine.length > 0 && <>
        <p><b>{t('map.bp.mine')}</b></p>
        <ul className="bp-mine">
          {mine.map(([name, p]) => (
            <li key={name} data-fix={name}><span className="mono">{name}</span> {p.lat.toFixed(4)}, {p.lon.toFixed(4)} <button className="btn btn-sm btn-quiet" onClick={() => { const u = { ...userPos }; delete u[name]; setUserPos(u); }}>{t('map.bp.remove')}</button></li>
          ))}
        </ul>
      </>}
    </div>
  );
}
