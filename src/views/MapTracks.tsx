// Oceanic organised tracks on the map: NAT from the FAA NMS public feed, plus any NAT/PACOTS message the user pastes.
// Only coordinates written in the message are drawn; named fixes are listed, never placed by guesswork.
import { useState } from 'react';
import L from 'leaflet';
import { levelText, parseTrackMessage, setStatus, type SetStatus, type Track, type TrackSet } from '../../shared/tracks';
import { useT } from '../i18n';
import { Icon, useFmt } from '../ui';

export interface TracksFeed { sets: TrackSet[]; fetchedAt: string | null; stale: boolean; error?: string; source?: string }
export type DirFilter = 'both' | 'east' | 'west';

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Sets worth drawing: current and next; if none of those exist, the most recent expired one (flagged). */
export function visibleSets(sets: TrackSet[], now = Date.now()): Array<{ set: TrackSet; status: SetStatus }> {
  const withSt = sets.map(set => ({ set, status: setStatus(set, now) }));
  const live = withSt.filter(x => x.status !== 'expired');
  if (live.length) return live;
  const last = withSt.filter(x => x.status === 'expired').sort((a, b) => (b.set.validTo ?? '').localeCompare(a.set.validTo ?? ''))[0];
  return last ? [last] : [];
}

export const trackKey = (set: TrackSet, tr: Track) => `${set.origin}|${set.issuer ?? ''}|${set.validFrom ?? ''}|${set.system}|${tr.id}`;

/** One Leaflet group with every visible track. Returns the group and a lookup to focus a track. */
export function drawTracks(entries: Array<{ set: TrackSet; status: SetStatus }>, dir: DirFilter, labels: { popup: (set: TrackSet, tr: Track, st: SetStatus) => string; tip: (set: TrackSet, tr: Track) => string }) {
  const g = L.layerGroup();
  const index = new Map<string, { bounds: L.LatLngBounds; line: L.Polyline }>();
  for (const { set, status } of entries) {
    for (const tr of set.tracks) {
      if (dir !== 'both' && tr.dir !== dir) continue;
      if (tr.points.length < 2) continue;
      const cls = `trk trk-${tr.dir} trk-${status}${set.origin === 'pasted' ? ' trk-pasted' : ''}`;
      const ll = tr.points.map(p => L.latLng(p.lat, p.lon));
      L.polyline(ll, { className: 'trk-halo', weight: 6, opacity: 0.55, interactive: false }).addTo(g);
      const dash = status === 'upcoming' ? '9 6' : status === 'expired' ? '3 5' : undefined;
      const bind = (l: L.Polyline) => l.bindTooltip(labels.tip(set, tr), { sticky: true, className: 'trk-tip' }).bindPopup(labels.popup(set, tr, status), { maxWidth: 320, className: 'trk-pop' }).addTo(g);
      // Solid runs between coordinates; a segment with a named fix in between (position unknown) is drawn dotted,
      // because the real route bends at that fix.
      let run: L.LatLng[] = [ll[0]];
      let first: L.Polyline | null = null;
      const flush = () => { if (run.length > 1) { const l = bind(L.polyline(run, { className: cls, weight: 2.5, dashArray: dash })); first = first ?? l; } };
      for (let i = 1; i < tr.points.length; i++) {
        if (tr.points[i].via.length) {
          flush();
          const l = bind(L.polyline([ll[i - 1], ll[i]], { className: `${cls} trk-gap`, weight: 2, dashArray: '2 6' }));
          first = first ?? l;
          run = [ll[i]];
        } else run.push(ll[i]);
      }
      flush();
      const line = first as L.Polyline | null;
      if (!line) continue;
      const ends = [ll[0], ll[ll.length - 1]];
      ends.forEach(p => L.marker(p, { icon: L.divIcon({ className: '', html: `<span class="trk-id trk-${tr.dir} trk-${status}">${esc(tr.id)}</span>`, iconSize: [20, 20], iconAnchor: [10, 10] }), interactive: false, keyboard: false }).addTo(g));
      index.set(trackKey(set, tr), { bounds: L.latLngBounds(ll), line });
    }
  }
  return { group: g, index };
}

export function useTrackText() {
  const t = useT();
  const f = useFmt();
  const when = (set: TrackSet) => (set.validFrom && set.validTo ? `${f.date(set.validFrom, 'UTC', { day: 'numeric', month: 'short' })} ${f.time(set.validFrom, 'UTC')}–${f.time(set.validTo, 'UTC')}` : t('trk.noValidity'));
  const dirName = (d: Track['dir']) => t(d === 'east' ? 'trk.east' : 'trk.west');
  const unit = (set: TrackSet) => (set.origin === 'demo' ? t('trk.demo') : set.origin === 'pasted' ? t('trk.pasted') : set.issuer === 'CZQX' ? 'CZQX Gander' : set.issuer === 'EGGX' ? 'EGGX Shanwick' : set.issuer ?? '—');
  const stName = (st: SetStatus) => t(`trk.st.${st}`);
  const levels = (tr: Track) => [tr.eastLevels.length ? `${t('trk.east')} ${levelText(tr.eastLevels)}` : '', tr.westLevels.length ? `${t('trk.west')} ${levelText(tr.westLevels)}` : '', tr.levels.length ? levelText(tr.levels) : ''].filter(Boolean).join(' · ') || '—';
  const popup = (set: TrackSet, tr: Track, st: SetStatus) => {
    const gaps = tr.points.filter(p => p.via.length).map(p => p.via.join(' ')).join(', ');
    return `<div class="trk-popc"><b>${esc(set.system === 'OTHER' ? t('trk.track') : set.system)} ${esc(tr.id)}</b> · ${esc(dirName(tr.dir))} · <span class="st st-${st}">${esc(stName(st))}</span>${set.origin === 'demo' ? ` <span class="st st-demo">${esc(t('trk.demo'))}</span>` : ''}`
      + `<div>${esc(when(set))}${set.tmi ? ` · TMI ${esc(set.tmi)}` : ''}${set.notam && set.origin === 'feed' ? ` · ${esc(set.notam)}` : ''}</div>`
      + `<div class="mono">${esc(tr.route.join(' '))}</div>`
      + `<div>${esc(t('trk.levels'))}: ${esc(levels(tr))}</div>`
      + (tr.nar.length ? `<div>NAR: ${esc(tr.nar.join(' '))}</div>` : '')
      + (tr.eurRts && !/NIL$/.test(tr.eurRts) ? `<div>EUR RTS: ${esc(tr.eurRts)}</div>` : '')
      + (tr.pbcs ? `<div><b>PBCS</b></div>` : '')
      + `<div class="muted">${esc(t('trk.endsNote', { a: tr.entry.join(' ') || '—', b: tr.exit.join(' ') || '—' }))}</div>`
      + (gaps ? `<div class="warn">${esc(t('trk.gapNote', { x: gaps }))}</div>` : '')
      + `<div class="muted">${esc(unit(set))}</div></div>`;
  };
  const tip = (set: TrackSet, tr: Track) => `${set.system === 'OTHER' ? t('trk.track') : set.system} ${tr.id} · ${[...tr.entry, '…', ...tr.exit].join(' ')}`;
  return { when, dirName, unit, stName, levels, popup, tip };
}

export function TracksPanel({ natOn, feed, loading, demo, dir, setDir, pasted, onPaste, onRemovePasted, onFocus, onRefresh }: {
  natOn: boolean; feed: TracksFeed | null; loading: boolean; demo: boolean; dir: DirFilter; setDir: (d: DirFilter) => void;
  pasted: TrackSet[]; onPaste: (text: string) => string | null; onRemovePasted: (i: number) => void;
  onFocus: (set: TrackSet, tr: Track) => void; onRefresh: () => void;
}) {
  const t = useT();
  const f = useFmt();
  const tx = useTrackText();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const shown = feed ? visibleSets(feed.sets) : [];
  const noneCurrent = feed && feed.sets.length > 0 && shown.every(x => x.status === 'expired');

  const SetCard = ({ set, status, remove }: { set: TrackSet; status: SetStatus; remove?: () => void }) => (
    <div className={`trkset st-${status}`} data-issuer={set.issuer ?? ''}>
      <div className="trkset-h">
        <b>{tx.unit(set)}</b>
        <span className={`st st-${status}`}>{tx.stName(status)}</span>
        {remove && <button className="icon-btn" onClick={remove} aria-label={t('trk.removePasted')} title={t('trk.removePasted')}><Icon.x /></button>}
      </div>
      <div className="small muted">{tx.when(set)}{set.tmi ? ` · TMI ${set.tmi}` : ''}</div>
      {set.partsExpected != null && set.parts < set.partsExpected && <div className="note warn small">{t('trk.missingParts', { a: set.parts, b: set.partsExpected })}</div>}
      <div className="trkchips">
        {set.tracks.filter(tr => dir === 'both' || tr.dir === dir).map(tr => (
          <button key={tr.id} className={`trkchip trk-${tr.dir}${tr.pbcs ? ' pbcs' : ''}`} onClick={() => onFocus(set, tr)} title={`${tr.route.join(' ')} — ${tx.levels(tr)}`} disabled={tr.points.length < 2}>
            {tr.id}
          </button>
        ))}
        {!set.tracks.length && <span className="small muted">{t('trk.noTracks')}</span>}
      </div>
    </div>
  );

  return (
    <div className="trkpanel">
      {(natOn || pasted.length > 0) && (
        <div className="seg sm" role="radiogroup" aria-label={t('trk.dir')}>
          {(['both', 'east', 'west'] as const).map(d => <button key={d} role="radio" aria-checked={dir === d} className={dir === d ? 'on' : ''} onClick={() => setDir(d)}>{t(`trk.dir.${d}`)}</button>)}
        </div>
      )}
      {natOn && demo && <p className="note small">{t('trk.demoNote')}</p>}
      {natOn && loading && !feed && <p className="small muted">{t('trk.loading')}</p>}
      {feed?.error && !feed.sets.length && <p className="note warn small">{t('trk.feedError', { x: feed.error })}</p>}
      {feed && (
        <p className="small muted trk-fresh">
          {feed.stale ? <span className="warnText">{t('trk.stale')} </span> : null}
          {feed.fetchedAt ? t('trk.checked', { x: `${f.time(feed.fetchedAt, 'UTC')}` }) : ''}
          {!demo && <> · <button className="linkish" onClick={onRefresh}>{t('refresh')}</button></>}
        </p>
      )}
      {noneCurrent && <p className="note warn small">{t('trk.noneCurrent')}</p>}
      {feed && !feed.sets.length && !feed.error && <p className="small muted">{t('trk.empty')}</p>}
      {shown.map(({ set, status }, i) => <SetCard key={`f${i}`} set={set} status={status} />)}
      {pasted.length > 0 && <div className="small muted trk-sub">{t('trk.pastedHead')}</div>}
      {pasted.map((set, i) => <SetCard key={`p${i}`} set={set} status={setStatus(set)} remove={() => onRemovePasted(i)} />)}
      {[...shown.map(x => x.set), ...pasted].some(st => st.tracks.some(tr => tr.pbcs)) && <p className="small muted trk-legend">{t('trk.pbcsLegend')}</p>}
      <details className="trkpaste">
        <summary>{t('trk.paste')}</summary>
        <p className="small muted">{t('trk.pacotsNote')}</p>
        <textarea value={text} onChange={e => setText(e.target.value)} rows={5} placeholder={t('trk.pastePh')} aria-label={t('trk.paste')} spellCheck={false} />
        <div className="row-gap">
          <button className="btn btn-sm" disabled={!text.trim()} onClick={() => { const r = onPaste(text); setMsg(r); if (!r) setText(''); }}>{t('trk.draw')}</button>
          <span className="small muted">{t('trk.pasteHelp')}</span>
        </div>
        {msg && <p className="note warn small">{msg}</p>}
      </details>
    </div>
  );
}

/** Parse a pasted message (validity year resolved against the time it was pasted). */
export function parsePasted(text: string, at: string): TrackSet {
  return parseTrackMessage(text, { ref: new Date(at), origin: 'pasted' });
}
