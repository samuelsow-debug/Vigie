// Recommended runway on the Airport weather page (1.40): the runway end that suits the wind (against your limits),
// the surface (RSC, precipitation) and the closures best, the runways in use beside it, every end ranked, and how the
// recommendation would change through the TAF. Advisory only.
import { useState } from 'react';
import type { EndOption, RunwayPick } from '../../shared/rwyPick';
import type { Wind } from '../../shared/types';
import type { WindAtEnd } from '../weatherWind';
import { windShort } from '../decode';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { recommendTaf } from '../rwyRec';
import { usePersist } from '../store';
import { useFmt } from '../ui';

type T = ReturnType<typeof useT>;
const nf = (n: number) => new Intl.NumberFormat('en-CA').format(n);

/** "Head 14 · XW 4/25 dry" for one end. */
function compText(o: EndOption, t: T): string {
  const parts: string[] = [];
  if (o.tail != null && o.tail > 0) parts.push(t('rr.tail', { n: o.tail, l: o.check.tail.limit }));
  else if (o.head != null) parts.push(t('rr.head', { n: o.head }));
  if (o.cross != null) parts.push(t('rr.cross', { n: o.cross, l: o.check.cross.limit }));
  else if (o.check.cross.worst != null) parts.push(t('rr.crossWorst', { n: o.check.cross.worst, l: o.check.cross.limit }));
  return parts.join(' · ');
}
const surfText = (o: EndOption, t: T, short = false) => `${t(`cc.surf.${o.cond}`)}${o.codes ? ` ${o.codes}` : ''}${o.condFrom === 'metar' ? ` (${t(short ? 'rr.byMetarShort' : 'rr.byMetar')})` : o.condFrom === 'manual' ? ` (${t('rr.manual')})` : o.condFrom === 'default' ? ` (${t('rr.noRsc')})` : ''}`;

function whyText(p: RunwayPick, t: T): string {
  return p.why.map(w => t(`rr.why.${w}`)).join(' · ');
}

export function RecChip({ v, pick }: { v: AirportView; pick: RunwayPick }) {
  const t = useT();
  if (!pick.best) return null;
  const off = pick.inUseOk === false;
  return (
    <span className={`rr-chip st-${pick.best.check.status}${off ? ' off' : ''}`} data-rr-chip={pick.config.map(o => o.id).join('/')} title={`${t('rr.title')}: ${pick.config.map(o => o.id).join(' / ')}${off ? ` — ${t('rr.notInUse', { x: v.inUse.join(' ') })}` : ''}`}>
      <span className="muted">{t('rr.short')}</span> {pick.config.map(o => o.id).join(' ')}
    </span>
  );
}

export function RwyRec({ v, pick, wind, caption, showTaf, noObs, staleAge, atEnd }: { atEnd?: WindAtEnd; v: AirportView; pick: RunwayPick; wind: Wind | null; caption: string; showTaf: boolean; /** no observation at all: nothing to recommend from */ noObs?: boolean; /** age of the observation when it is stale ("3 h 05") */ staleAge?: string | null }) {
  const t = useT();
  const f = useFmt();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const lang = usePersist(s => s.prefs.lang);
  const [all, setAll] = useState(false);
  const b = pick.best;
  const steps = showTaf ? recommendTaf(v, Date.now(), 12) : [];
  const inUse = pick.options.filter(o => o.inUse);
  const inUseOut = inUse.filter(o => !pick.config.includes(o));
  const surfs = [...new Set(pick.config.map(o => surfText(o, t)))];
  const inUseWhy = (o: EndOption) => [o.closedBy ? `${t('rr.closed')} ${o.closedBy}` : compText(o, t), o.cond !== 'dry' ? `${t(`cc.surf.${o.cond}`)}${o.codes ? ` ${o.codes}` : ''}` : '', o.check.status === 'over' || o.check.status === 'near' ? t(`rr.st.${o.check.status}`) : ''].filter(Boolean).join(', ');
  return (
    <section className="rr" data-rr aria-label={t('rr.title')}>
      <div className="rr-h">
        <span className="eyebrow">{t('rr.title')}</span>
        <span className="small muted">{caption} · {windShort(wind, v.ap, magnetic, lang)}</span>
      </div>
      {staleAge && !noObs && <p className="note warn small" data-rr-stale>{t('rr.staleObs', { a: staleAge })}</p>}
      {!v.ap?.runways.length ? <p className="small muted">{t('rr.noRunways')}</p> : noObs ? <p className="note warn" data-rr-noobs>{t('rr.noObs')}</p> : !b ? <p className="note warn" data-rr-none>{t('rr.none')}</p> : (
        <>
          <div className="rr-main">
            <span className="rr-cfg" data-rr-best={pick.config.map(o => o.id).join('/')}>
              {pick.config.map(o => <span key={o.id} className={`rr-best st-${o.check.status}`} data-rr-end={o.id} title={`${o.id}: ${compText(o, t)} · ${surfText(o, t)}${o.lengthFt ? ` · ${nf(o.lengthFt)} ft` : ''}`}>{o.id}</span>)}
            </span>
            <span className="rr-why">
              <b>{compText(b, t)}</b> · {surfs.length === 1 ? surfs[0] : pick.config.map(o => `${o.id} ${surfText(o, t, true)}`).join(' · ')}
              {pick.config.some(o => o.lengthFt) && <span className="muted"> · {pick.config.map(o => `${pick.config.length > 1 ? `${o.id} ` : ''}${o.lengthFt ? nf(o.lengthFt) : '—'} ft`).join(', ')}</span>}
              <span className="small muted" data-rr-why> — {whyText(pick, t)}{pick.basis !== 'wind' ? ` (${t(`rr.basis.${pick.basis}`)})` : ''}</span>
            </span>
          </div>
          {pick.parallelsOut.length > 0 && (
            <p className="small rr-inuse off" data-rr-parout>{t('rr.parOut', { x: pick.parallelsOut.map(o => `${o.id} (${o.closedBy ? `${t('rr.closed')} ${o.closedBy}` : [o.cond === 'contam' ? `${t('cc.surf.contam')}${o.codes ? ` ${o.codes}` : ''}` : '', o.check.status === 'over' ? compText(o, t) : ''].filter(Boolean).join(', ')})`).join(' · ') })}</p>
          )}
          {pick.windBest && !pick.config.includes(pick.windBest) && (
            <p className="small rr-alt" data-rr-alt={pick.windBest.id}>
              {t('rr.windBest', { x: pick.windBest.id, c: compText(pick.windBest, t), s: surfText(pick.windBest, t, true) })}
            </p>
          )}
          {pick.inUseOk && inUseOut.filter(o => !pick.parallelsOut.includes(o)).length > 0 && (
            <p className="small rr-inuse off" data-rr-inuse="partly">{t('rr.inUseOut', { x: inUseOut.map(o => `${o.id} (${inUseWhy(o)})`).join(' · ') })}</p>
          )}
          {pick.why.includes('inUseWithin') ? null : inUse.length > 0 ? (
            <p className={`small rr-inuse${pick.inUseOk ? '' : ' off'}`} data-rr-inuse={pick.inUseOk ? 'match' : 'differs'}>
              {pick.inUseOk ? t('rr.inUseMatch', { x: inUse.map(o => o.id).join(' ') })
                : t('rr.inUseDiff', { x: inUse.map(o => `${o.id} (${inUseWhy(o)})`).join(' · ') })}
            </p>
          ) : <p className="small muted">{t('rr.noInUse')}</p>}
        </>
      )}
      {steps.length > 0 && (
        <p className="small rr-taf" data-rr-taf>
          <span className="muted">{t('rr.taf')}</span>{' '}
          {steps.length === 1 && <span data-rr-taf-same>{t('rr.tafSame', { x: steps[0].pick.config.map(o => o.id).join(' ') || '—' })} </span>}
          {steps.length > 1 && steps.map((s, i) => (
            <span key={s.at} className="rr-step">{i > 0 && <span className="arr"> → </span>}<b className="mono">{f.time(new Date(s.at).toISOString(), v.tz)}</b> {s.pick.config.map(o => o.id).join(' ') || '—'}{s.pick.best && s.pick.best.check.status !== 'ok' ? <span className={`tag tag-${s.pick.best.check.status === 'over' ? 'crit' : 'warn'}`}>{t(`rr.st.${s.pick.best.check.status}`)}</span> : null} <span className="muted">({windShort(s.wind, v.ap, magnetic, lang)})</span></span>
          ))}
        </p>
      )}
      {pick.options.length > 0 && (
        <>
          <button className="linkish small" onClick={() => setAll(a => !a)} aria-expanded={all} data-rr-all>{all ? t('rr.hideAll') : t('rr.showAll', { n: pick.options.length })}</button>
          {all && (
            <div className="scroll">
              <table className="xwtab rr-tab" data-rr-table>
                <thead><tr><th>{t('rr.col.end')}</th><th>{t('rr.col.wind')}</th><th>{t('rr.col.surface')}</th><th className="num">{t('rr.col.length')}</th><th>{t('rr.col.status')}</th></tr></thead>
                <tbody>
                  {pick.options.map(o => (
                    <tr key={o.id} className={`${pick.config.includes(o) ? 'best ' : ''}${o.closedBy ? 'closed' : ''}`} data-rr-row={o.id}>
                      <td className="mono"><b>{o.id}</b>{o.inUse && <span className="tag">{t('rr.inUseTag')}</span>}</td>
                      <td>{o.hdgTrue == null ? '—' : compText(o, t)}{atEnd && <small> · {atEnd(o.id).station ?? atEnd(o.id).source}</small>}</td>
                      <td title={surfText(o, t)}>{surfText(o, t, true)}</td>
                      <td className="num">{o.lengthFt ? nf(o.lengthFt) : '—'}</td>
                      <td>{o.closedBy ? <span className="tag tag-crit">{t('rr.closed')} {o.closedBy}</span> : <span className={`rr-st st-${o.check.status}`}>{t(`rr.st.${o.check.status}`)}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <p className="small muted rr-note">{t('rr.note')}</p>
    </section>
  );
}
