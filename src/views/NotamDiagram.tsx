// Synchronized NOTAM diagram: the map never claims that a future runway configuration is known.
import { useMemo } from 'react';
import { diagramAt } from '../../shared/admTimeline';
import { useAdm } from '../adm';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { useFmt } from '../ui';
import { AdmSvg, admWhat } from './AdmDiagram';

export function NotamDiagram({ v, at, live, incomplete, onOpen }: {
  v: AirportView; at: number; live: boolean; incomplete: boolean; onOpen: (id: string) => void;
}) {
  const t = useT(), f = useFmt();
  const { d: raw, state, reload } = useAdm(v.ap, true);
  const d = raw?.icao === v.icao && raw.ways.length ? raw : null;
  const result = useMemo(() => diagramAt(d, v.movement, at, v.ap?.runways), [d, v.movement, at, v.ap]);
  const inUse = useMemo(() => live && !v.atisStale ? [...new Set([...v.arr, ...v.dep])] : [], [live, v.atisStale, v.arr, v.dep]);
  const end = (iso: string | null) => iso ? f.timeDay(iso, v.tz, new Date(at).toISOString()) : 'PERM';
  if (!v.ap) return null;
  return (
    <div className="nt-inspect-map" data-nt-diagram={v.icao} data-nt-at={new Date(at).toISOString()} data-nt-live={live}>
      {incomplete && <p className="note warn small">{t('nt.incomplete')}</p>}
      {!live && <p className="small muted">{t('nt.inspect.forecast')}</p>}
      {state === 'loading' && !d && <p className="small muted">{t('adm.loading')}</p>}
      {state === 'empty' && !d && <p className="note warn small">{t('adm.none', { e: raw?.error ?? '' })} <button className="linkish" onClick={reload}>{t('adm.retry')}</button></p>}
      {d && <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={result.mapped} inUse={inUse} bundled={v.ap.runways} zoomable />}
      <div className="adm-legend small">
        <span><i className="sw now" />{t('nt.inspect.closed')}</span>
        <span><i className="sw restricted" />{t('adm.lg.restricted')}</span>
        {inUse.length > 0 && <span><i className="sw inuse" />{t('adm.lg.inuse')}</span>}
      </div>
      {result.mapped.length ? <ul className="adm-list small nt-inspect-list">
        {result.mapped.map((c, i) => <li key={i}><i className={`sw ${c.state}`} />
          <button className="linkish" onClick={() => onOpen(c.notam)} title={c.text}>{admWhat(c, t)} · {c.notam}</button>
          {' · '}{t('nt.inspect.until', { t: end(c.end) })}{v.movement.some(n => n.id === c.notam && n.endEst) ? ' EST' : ''}
        </li>)}
      </ul> : <p className="small muted">{t('nt.inspect.none')}</p>}
      {result.other.length > 0 && <div className="nt-inspect-other small">
        <b>{t('nt.inspect.other')}</b>
        <ul className="adm-list nt-inspect-list">{result.other.map((n, i) => <li key={n.id + i}>
          <button className="linkish mono" onClick={() => onOpen(n.id)}>{n.id}</button> · {f.lang === 'fr' && n.textFr ? n.textFr : n.text}
        </li>)}</ul>
      </div>}
      <p className="small muted">{t('nt.inspect.disclaimer')}</p>
      {d && <p className="small muted adm-src">{t('adm.src', { d: d.fetchedAt.slice(0, 10) })}{d.error ? ` · ${t('adm.stale')}` : ''}
        {' '}<button className="linkish" onClick={reload} disabled={state === 'loading'}>{t('adm.refresh')}</button>
        {!d.fix && <> · {t(d.fixError ? 'adm.fix.failed' : 'adm.unchecked')}</>}
      </p>}
    </div>
  );
}
