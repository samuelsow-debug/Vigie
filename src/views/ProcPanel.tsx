// Layer panel for STARs, approaches and SIDs: runways in use / all, a checkbox for each STAR, each runway's approaches
// and each SID, and jet / non-jet SIDs. What is unticked is kept in this browser (layerPrefs.proc.off), so a procedure
// added to the data later shows by default.
import { approachShortName, procKey, selectProcedures, type AirportProcedures, type SidAcft } from '../../shared/procedures';
import { procNameKey, procSummary, type ProcKind, type ProcNotam } from '../../shared/procNotam';
import { useLive } from '../store';
import type { AirportView } from '../derive';
import { Seg } from '../ui';

type T = (k: string, v?: Record<string, string | number>) => string;
export interface ProcPrefs { all?: boolean; stars?: boolean; iaps?: boolean; sids?: boolean; sidAcft?: SidAcft; off?: string[] }
export type ProcFeed = { state: 'idle' | 'loading' | 'ok' | 'none' | 'error'; airports: Record<string, AirportProcedures>; error?: string };

export function ProcPanel({ procs, views, prefs, set, t }: { procs: ProcFeed; views: AirportView[]; prefs: ProcPrefs; set: (p: ProcPrefs) => void; t: T }) {
  const all = Boolean(prefs.all), starsOn = prefs.stars !== false, iapsOn = prefs.iaps !== false, sidsOn = prefs.sids !== false;
  const sidAcft = prefs.sidAcft ?? 'all';
  const off = new Set(prefs.off ?? []);
  const airports = procs.state === 'ok' ? Object.entries(procs.airports) : [];
  const many = airports.length > 1;
  type Kind = 'star' | 'iap' | 'sid';
  const keysOf = (kind: Kind) => airports.flatMap(([icao, p]) => kind === 'star' ? p.stars.map(s => procKey('star', icao, s.id))
    : kind === 'iap' ? p.iaps.map(i => procKey('iap', icao, i.rwy))
    : (p.sids ?? []).filter(s => s.kind === 'RNAV').map(s => procKey('sid', icao, s.id)));
  const withSids = airports.filter(([, p]) => p.sids?.length);
  const toggle = (k: string, show: boolean) => { const n = new Set(off); if (show) n.delete(k); else n.add(k); set({ ...prefs, off: [...n] }); };
  const showAll = (kind: Kind) => set({ ...prefs, off: [...off].filter(k => !k.startsWith(kind + ':')) });
  const hideAll = (kind: Kind) => set({ ...prefs, off: [...new Set([...off, ...keysOf(kind)])] });
  // which ones serve the arrival runways in use (to say why a ticked one is not drawn while "Runways in use" is chosen)
  const inUse = (icao: string, p: AirportProcedures) => {
    const v = views.find(x => x.icao === icao);
    const s = selectProcedures(p, v?.arr ?? [], false);
    return { stars: new Set(s.stars.map(x => x.star.id)), iaps: new Set(s.iaps.map(x => x.rwy)) };
  };

  const head = (kind: Kind, on: boolean, label: string) => {
    const keys = keysOf(kind), shown = keys.filter(k => !off.has(k)).length;
    return (
      <div className="pr-gh">
        <label className="lyr"><input type="checkbox" data-group={kind} checked={on} onChange={e => set({ ...prefs, [kind === 'star' ? 'stars' : kind === 'iap' ? 'iaps' : 'sids']: e.target.checked })} />
          <span><i className={`pr-sw ${kind}`} aria-hidden="true" />{label} <span className="muted">({shown}/{keys.length})</span></span></label>
        <button className="btn btn-sm btn-quiet" data-all={kind} disabled={!on || shown === keys.length} onClick={() => showAll(kind)} aria-label={`${t('map.pr.allBtn')} — ${label}`}>{t('map.pr.allBtn')}</button>
        <button className="btn btn-sm btn-quiet" data-none={kind} disabled={!on || shown === 0} onClick={() => hideAll(kind)} aria-label={`${t('map.pr.noneBtn')} — ${label}`}>{t('map.pr.noneBtn')}</button>
      </div>
    );
  };
  const notInUse = <small className="pr-off">{t('map.pr.notInUse')}</small>;
  // SID / STAR NOTAMs (1.45): in force or to come, per airport, and on each procedure they name
  const live = (p: ProcNotam) => p.notam.intervals.some(i => !i.end || Date.parse(i.end) > Date.now());
  const pnOf = (icao: string) => (views.find(x => x.icao === icao)?.procNotams ?? []).filter(live);
  const openNotam = (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } });
  const nTag = (p: ProcNotam) => (
    <button key={p.notam.id} type="button" className={`tag linkish pr-notam${p.effect === 'restricted' ? ' tag-warn' : ''}`} title={p.notam.text}
      onClick={e => { e.preventDefault(); e.stopPropagation(); openNotam(p.notam.id); }} data-proc-notam={p.notam.id}>NOTAM {p.notam.id}</button>
  );
  const tagsFor = (icao: string, kind: ProcKind, name: string) => pnOf(icao).filter(p => p.names.some(n => n.kind === kind && n.name === procNameKey(name))).map(nTag);

  return (
    <div className="bp-panel small pr-panel">
      <p className="muted">{procs.state === 'ok' ? t('map.pr.note', { list: airports.map(([i]) => i).join(', ') || '—' }) : procs.state === 'none' ? t('map.pr.none') : procs.state === 'error' ? t('map.pr.err', { e: procs.error ?? '' }) : t('map.pr.loading')}</p>
      {airports.map(([icao, p]) => <p key={icao} className="muted">{p.source}</p>)}
      {views.filter(v => pnOf(v.icao).length).map(v => (
        <div key={v.icao} className="pr-notams" data-pr-notams={v.icao}>
          <b>{v.icao}</b> {t('map.pr.notams')}
          <ul>{pnOf(v.icao).map(p => <li key={p.notam.id}>{nTag(p)} <span className="mono">{procSummary(p)}</span>{p.effect !== 'other' && <span className="muted"> · {t(`al.eff.${p.effect}`)}</span>}</li>)}</ul>
        </div>
      ))}
      <Seg label={t('map.procs')} value={all ? 'all' : 'use'} onChange={v => set({ ...prefs, all: v === 'all' })} options={[{ v: 'use', label: t('map.pr.inUse') }, { v: 'all', label: t('map.pr.all') }]} />
      {airports.length > 0 && <>
        {head('star', starsOn, t('map.pr.stars'))}
        {airports.map(([icao, p]) => {
          const use = inUse(icao, p);
          return (
            <ul key={icao} className={`pr-list${starsOn ? '' : ' dim'}`} aria-label={`${icao} ${t('map.pr.stars')}`}>
              {many && <li className="pr-ap">{icao}</li>}
              {p.stars.map(s => {
                const k = procKey('star', icao, s.id);
                return (
                  <li key={k} data-proc={k}>
                    <label><input type="checkbox" checked={!off.has(k)} disabled={!starsOn} onChange={e => toggle(k, e.target.checked)} />
                      <span>{s.name} <small className="mono">{s.code}</small>{!all && !use.stars.has(s.id) && notInUse}{tagsFor(icao, 'star', s.name)}</span></label>
                  </li>
                );
              })}
            </ul>
          );
        })}
        {head('iap', iapsOn, t('map.pr.iaps'))}
        {airports.map(([icao, p]) => {
          const use = inUse(icao, p);
          return (
            <ul key={icao} className={`pr-list${iapsOn ? '' : ' dim'}`} aria-label={`${icao} ${t('map.pr.iaps')}`}>
              {many && <li className="pr-ap">{icao}</li>}
              {p.iaps.map(i => {
                const k = procKey('iap', icao, i.rwy);
                return (
                  <li key={k} data-proc={k}>
                    <label><input type="checkbox" checked={!off.has(k)} disabled={!iapsOn} onChange={e => toggle(k, e.target.checked)} />
                      <span>{t('map.pr.rwyLbl', { rwy: i.rwy })} <small>{[...new Set(i.procs.map(x => approachShortName(x.name)))].join(' · ')}</small>{!all && !use.iaps.has(i.rwy) && notInUse}</span></label>
                  </li>
                );
              })}
            </ul>
          );
        })}
        {withSids.length > 0 && <>
          {head('sid', sidsOn, t('map.pr.sids'))}
          <Seg label={t('map.pr.sidAcft')} value={sidAcft} onChange={v => set({ ...prefs, sidAcft: v as SidAcft })}
            options={(['all', 'jet', 'nonjet'] as const).map(v => ({ v, label: t(`map.pr.acftOpt.${v}`) }))} />
          {withSids.map(([icao, p]) => (
            <ul key={icao} className={`pr-list${sidsOn ? '' : ' dim'}`} aria-label={`${icao} ${t('map.pr.sids')}`}>
              {withSids.length > 1 && <li className="pr-ap">{icao}</li>}
              {(p.sids ?? []).map(s => {
                const k = procKey('sid', icao, s.id);
                const other = sidAcft !== 'all' && s.acft && s.acft !== sidAcft;
                const tag = s.acft ? <small className="pr-acft">{t(`map.pr.acftOpt.${s.acft}`)}</small> : null;
                return s.kind === 'RNAV' ? (
                  <li key={k} data-proc={k}>
                    <label><input type="checkbox" checked={!off.has(k)} disabled={!sidsOn} onChange={e => toggle(k, e.target.checked)} />
                      <span>{s.name} <small className="mono">{s.code}</small> {tag}{other && <small className="pr-off">{t('map.pr.otherAcft')}</small>}{tagsFor(icao, 'sid', s.name)}</span></label>
                  </li>
                ) : (
                  <li key={k} data-proc={k} className="pr-vec"><span>{s.name} <small className="mono">{s.code}</small> <small className="pr-off">{t('map.pr.vecOnly')}</small>{tagsFor(icao, 'sid', s.name)}</span></li>
                );
              })}
            </ul>
          ))}
        </>}
      </>}
    </div>
  );
}
