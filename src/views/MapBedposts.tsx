// Arrival fixes ("bedposts") on the map. Which: the user's own list for an airport, else the NOC bedposts (CYYZ,
// CYUL), else the FAA AADC list. A bedpost that is an arrival procedure is drawn at its reference fix (CARTR → LATTS,
// DUVOS → BOXUM from its chart code BOXUM.DUVOS4…), one marker per point; the point carrying the procedure's own
// name, when its position is known, is drawn as a small secondary point. Positions: the user's entries › NOC positions served by Vigie's server
// (VIGIE_BEDPOST_POS) › public FAA data. A point with no known position is listed, never placed by guesswork.
import { useState } from 'react';
import L from 'leaflet';
import { bedpostList, distNm, FIX_SOURCE_LABEL, fixCounts, isFixName, parseNameList, parsePositionLines, placeBedposts, pointPos, type Bedpost, type ListSource, type PlacedFix } from '../../shared/arrivalFixes';
import type { DemandAirport } from '../../shared/aadc';

type T = (k: string, v?: Record<string, string | number>) => string;
type Pos = Record<string, { lat: number; lon: number }>;
type Src = PlacedFix['src'];
export interface BpPoint { point: string; lat: number; lon: number; src: Src; bedposts: Bedpost[] }
export interface BpWpt { name: string; lat: number; lon: number; src: Src; via: Bedpost }
export interface BedpostAirport {
  icao: string; ap: { lat: number; lon: number }; list: Bedpost[]; from: ListSource;
  points: BpPoint[]; wpts: BpWpt[]; missing: string[];
  counts: Record<string, number> | null; aadcFixes: string[];
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function bedpostAirports(views: Array<{ icao: string; ap: { lat: number; lon: number } | null }>, demand: Record<string, { ok: boolean; data?: DemandAirport }> | null | undefined,
  userPos: Pos, nocPos: Pos, userLists: Record<string, string[]>, live: boolean, now: number): BedpostAirport[] {
  const out: BedpostAirport[] = [];
  for (const v of views) {
    if (!v.ap) continue;
    const d = demand?.[v.icao]?.ok ? demand[v.icao].data : undefined;
    const aadcFixes = d ? d.fixes.filter(isFixName) : [];
    const bl = bedpostList(v.icao, userLists, live ? aadcFixes : null);
    if (!bl) continue;
    const { placed } = placeBedposts(bl.list, userPos, nocPos);
    const points: BpPoint[] = [];
    for (const p of placed) {
      const at = points.find(x => x.point === p.point);
      if (at) at.bedposts.push(p); else points.push({ point: p.point, lat: p.lat, lon: p.lon, src: p.src, bedposts: [p] });
    }
    const missing = [...new Set(bl.list.filter(b => isFixName(b.name) && !points.some(x => x.point === (b.fix ?? b.name))).map(b => b.fix ?? b.name))];
    const wpts: BpWpt[] = [];
    for (const b of bl.list) {
      if (!b.fix || b.fix === b.name) continue;
      const q = pointPos(b.name, userPos, nocPos);
      if (q) wpts.push({ name: b.name, lat: q.lat, lon: q.lon, src: q.src, via: b });
    }
    out.push({ icao: v.icao, ap: v.ap, list: bl.list, from: bl.from, points, wpts, missing, aadcFixes, counts: d ? fixCounts(d.buckets, now) : null });
  }
  return out;
}

const srcLabel = (s: Src, t: T) => (s === 'user' ? t('map.bp.srcUser') : s === 'noc' ? t('map.bp.srcNoc') : FIX_SOURCE_LABEL[s]);

/** One tooltip line per bedpost at a point: spoken name, direction served, the arrival and its chart code. */
function bpLine(b: Bedpost, point: string, t: T): string {
  const bits = [
    b.name !== point ? `<b>${esc(b.name)}</b>` : '',
    b.spoken && b.spoken !== b.name ? `“${esc(b.spoken)}”` : '',
    b.dir ? t(`map.bp.dir.${b.dir}`) : '',
    b.proc ? `${t('map.bp.arrival', { proc: esc(b.proc) })}${b.code ? ` (${esc(b.code)})` : ''}` : '',
  ].filter(Boolean);
  return bits.join(' · ');
}

export function drawBedposts(items: BedpostAirport[], t: T): L.LayerGroup {
  const g = L.layerGroup();
  for (const a of items) {
    for (const p of a.points) {
      L.polyline([[p.lat, p.lon], [a.ap.lat, a.ap.lon]], { weight: 1, dashArray: '2 5', className: 'bp-line', interactive: false }).addTo(g);
      // AADC counts arrivals only over its own fixes for the airport; other points get no number
      const counted = a.counts != null && a.aadcFixes.includes(p.point);
      const n = counted ? a.counts![p.point] ?? 0 : null;
      const also = p.bedposts.filter(b => b.name !== p.point).map(b => b.name);
      const lines = p.bedposts.map(b => bpLine(b, p.point, t)).filter(Boolean);
      const count = a.counts == null ? t('map.bp.noCount') : counted ? t('map.bp.next1h', { n: n! }) : t('map.bp.notAadc');
      const tip = `<b>${esc(p.point)}</b> — ${t('map.bp.fixOf', { icao: a.icao })}${lines.length ? `<br>${lines.join('<br>')}` : ''}<br>${count}<br><span class="muted">${t('map.bp.pos')}: ${esc(srcLabel(p.src, t))}</span>`;
      L.marker([p.lat, p.lon], {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="bp${p.src === 'user' ? ' user' : ''}" data-fix="${esc(p.point)}" data-icao="${a.icao}" data-bp="${esc(p.bedposts.map(b => b.name).join(' '))}"><i></i><b>${esc(p.point)}</b>${also.length ? `<small>${esc(also.join(' · '))}</small>` : ''}${n != null && n > 0 ? `<em>${n}</em>` : ''}</span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -8] }).addTo(g);
    }
    for (const w of a.wpts) {
      const tip = `<b>${esc(w.name)}</b> — ${t('map.bp.wptOf', { proc: esc(w.via.proc ?? w.name), icao: a.icao, fix: esc(w.via.fix ?? '') })}<br><span class="muted">${t('map.bp.pos')}: ${esc(srcLabel(w.src, t))}</span>`;
      L.marker([w.lat, w.lon], {
        keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<span class="bp wpt" data-wpt="${esc(w.name)}" data-icao="${a.icao}"><i></i><b>${esc(w.name)}</b></span>` }),
      }).bindTooltip(tip, { direction: 'top', offset: [0, -6] }).addTo(g);
    }
  }
  return g;
}

/** Layer-panel block: lists per airport (editable), points with no known position, and pasting positions. */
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
    const owners = (name: string) => items.filter(a => a.list.some(b => b.name === name || b.fix === name));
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

  const missing = items.flatMap(a => a.missing);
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
              : <div className="bp-names mono">{a.list.map(b => <span key={b.name} className={a.missing.includes(b.fix ?? b.name) ? 'nopos' : ''} title={b.fix && b.fix !== b.name ? `${b.proc ?? b.name} → ${b.fix}` : undefined}>{b.name}{b.fix && b.fix !== b.name ? <small>→{b.fix}</small> : null}</span>)}</div>}
          </li>
        ))}
      </ul>
      {missing.length > 0 && <>
        <p><b>{t('map.bp.missing', { n: missing.length })}</b> <span className="mono bp-miss">{missing.join(' ')}</span></p>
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
