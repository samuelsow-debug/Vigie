// ILS and CAT II/III on the runway card (1.44): which runway ends have an ILS, CAT II or CAT II/III approach, and
// what the aerodrome NOTAMs take away on the day chosen (today and the next six days, or any date).
import { useMemo, useState } from 'react';
import { addDays, dayKey, startOfDay } from '../../shared/tz';
import { LEVEL_LABEL, blocks, windowsIn, type IlsImpact, type IlsLevel, type Window } from '../../shared/ils';
import { isActiveAt } from '../../shared/notam';
import { allEnds } from '../airports';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { useIlsEquip } from '../ils';
import { useLive, usePersist } from '../store';
import { useFmt } from '../ui';

const openNotam = (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } });
const BLOCKING = (x: IlsImpact) => blocks(x.effect) !== 'maybe';

/** Day [from, to) in the display mode (UTC or the airport's local time). */
function useDay(v: AirportView, key: string | null) {
  const mode = usePersist(s => s.prefs.timeMode);
  const today = startOfDay(Date.now(), mode, v.tz);
  if (!key) return { mode, today, from: today.getTime(), to: addDays(today, 1, mode, v.tz).getTime() };
  const [y, m, d] = key.split('-').map(Number);
  const from = startOfDay(Date.UTC(y, m - 1, d, 12), mode, v.tz);
  return { mode, today, from: from.getTime(), to: addDays(from, 1, mode, v.tz).getTime() };
}

/** Impacts in force at some time of [from, to), with their windows. */
export function impactsOn(v: AirportView, from: number, to: number): Array<{ x: IlsImpact; w: Window[] }> {
  return v.ils.map(x => ({ x, w: windowsIn(x.notam, from, to) })).filter(e => e.w.length);
}

/** Compact line on the card: the CAT II/III runway ends (struck when taken away now) and the ILS out now. */
export function IlsLine({ v }: { v: AirportView }) {
  const t = useT();
  const eq = useIlsEquip(v.icao);
  const now = Date.now();
  const nowOut = v.ils.filter(x => isActiveAt(x.notam, now) && BLOCKING(x));
  const lvl = eq.rows.filter(r => r.level !== 'ils');
  if (!lvl.length && !nowOut.length) return null;
  const outFor = (rwy: string, level: IlsLevel) => nowOut.find(x => x.rwys.includes(rwy) && (blocks(x.effect) === 'ils' || blocks(x.effect) === 'cat23' || (x.effect === 'cat3' && level === 'cat23')));
  const groups: Array<[IlsLevel, typeof lvl]> = (['cat23', 'cat2'] as const).map(l => [l, lvl.filter(r => r.level === l)] as [IlsLevel, typeof lvl]).filter(g => g[1].length);
  const ilsOut = nowOut.filter(x => blocks(x.effect) === 'ils');
  return (
    <span className="ils-line" data-ils-line>
      {groups.map(([l, rows]) => (
        <span key={l} title={t('ils.lineHint')}>
          <span className="muted">{LEVEL_LABEL[l]}</span>{' '}
          {rows.map(r => { const o = outFor(r.rwy, r.level); return <b key={r.rwy} className={`mono${o ? ' out' : ''}`} title={o ? `${o.item} ${o.cond} — ${o.notam.id}` : undefined} data-ils-cat={r.rwy}>{r.rwy} </b>; })}
        </span>
      ))}
      {ilsOut.map(x => (
        <button key={x.notam.id} className="tag tag-warn linkish" onClick={() => openNotam(x.notam.id)} title={x.notam.text} data-ils-out={x.notam.id}>
          {x.item} {x.rwys.join(' ')} {x.cond}
        </button>
      ))}
    </span>
  );
}

/** Number of ILS / CAT II-III outages (not the lighting or RVR ones) in force at some time today. */
export function useIlsTodayCount(v: AirportView): number {
  const { from, to } = useDay(v, null);
  return impactsOn(v, from, to).filter(e => BLOCKING(e.x)).length;
}

function Editor({ v }: { v: AirportView }) {
  const t = useT();
  const all = usePersist(s => s.prefs.ilsEquip ?? {});
  const setPref = usePersist(s => s.setPref);
  const cur = all[v.icao] ?? {};
  const set = (end: string, val: string) => {
    const next = { ...cur };
    if (val) next[end] = val as IlsLevel; else delete next[end];
    const copy = { ...all, [v.icao]: next };
    if (!Object.keys(next).length) delete copy[v.icao];
    setPref('ilsEquip', copy);
  };
  const ends = allEnds(v.ap).map(e => e.end.id);
  return (
    <details className="ils-edit" data-ils-edit open={!Object.keys(cur).length || undefined}>
      <summary>{t('ils.edit')}</summary>
      <p className="small muted">{t('ils.editHelp')}</p>
      <div className="ils-edit-grid">
        {ends.map(e => (
          <label key={e}>
            <span className="mono">{e}</span>
            <select value={cur[e] ?? ''} onChange={ev => set(e, ev.target.value)} data-ils-set={e}>
              <option value="">—</option>
              <option value="ils">ILS (CAT I)</option>
              <option value="cat2">CAT II</option>
              <option value="cat23">CAT II/III</option>
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

export function IlsPanel({ v }: { v: AirportView }) {
  const t = useT();
  const f = useFmt();
  const [key, setKey] = useState<string | null>(null);
  const { mode, today, from, to } = useDay(v, key);
  const eq = useIlsEquip(v.icao);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(today, i, mode, v.tz)), [today.getTime(), mode, v.tz]); // eslint-disable-line react-hooks/exhaustive-deps
  const selKey = dayKey(from, mode, v.tz);
  const on = impactsOn(v, from, to);
  const ends = allEnds(v.ap).map(e => e.end.id);
  const equip = new Map(eq.rows.map(r => [r.rwy, r]));
  const rows = ends.filter(e => equip.has(e) || on.some(o => o.x.rwys.includes(e)));
  for (const r of eq.rows) if (!rows.includes(r.rwy)) rows.push(r.rwy);
  const loose = on.filter(o => !o.x.rwys.length);
  const iso = (ms: number) => new Date(ms).toISOString();
  const win = (w: Window) => (w.fromBefore && w.toAfter ? t('ils.allDay') : w.fromBefore ? t('ils.until', { t: f.time(iso(w.end), v.tz) }) : w.toAfter ? t('ils.from', { t: f.time(iso(w.start), v.tz) }) : `${f.time(iso(w.start), v.tz)}–${f.time(iso(w.end), v.tz)}`);
  const item = (o: { x: IlsImpact; w: Window[] }) => (
    <button key={o.x.notam.id + o.x.item} className={`ils-x eff-${o.x.effect}`} onClick={() => openNotam(o.x.notam.id)} title={o.x.notam.text} data-ils-notam={o.x.notam.id} data-ils-eff={o.x.effect}>
      <b>{o.x.item} {o.x.cond}</b>
      <span className="ils-when">{o.w.map(win).join(', ')}{o.x.notam.endEst && o.w.some(w => !w.toAfter) ? ' EST' : ''}</span>
      <span className="ils-eff">{t(`ils.eff.${o.x.effect}`)}</span>
      <span className="mono muted">{o.x.notam.id}</span>
    </button>
  );
  const capOld = eq.cap?.validTo != null && eq.cap.validTo < Date.now();
  return (
    <div className="ils" data-ils={v.icao}>
      <div className="ils-days" role="group" aria-label={t('ils.day')}>
        {days.map((d, i) => {
          const k = dayKey(d, mode, v.tz);
          const n = impactsOn(v, d.getTime(), addDays(d, 1, mode, v.tz).getTime()).filter(e => BLOCKING(e.x)).length;
          return (
            <button key={k} className={`chip${k === selKey ? ' on' : ''}`} aria-pressed={k === selKey} onClick={() => setKey(i === 0 ? null : k)} data-ils-day={k}>
              {i === 0 ? t('ils.today') : f.date(d.toISOString(), v.tz, { weekday: 'short', day: 'numeric' })}
              {n > 0 && <span className="ils-n">{n}</span>}
            </button>
          );
        })}
        <input type="date" value={selKey} onChange={e => e.target.value && setKey(e.target.value)} aria-label={t('ils.pick')} data-ils-date />
        <span className="small muted">{mode === 'utc' ? 'UTC' : f.zone(iso(from), v.tz)}</span>
      </div>
      {rows.length ? (
        <table className="ils-tbl">
          <thead><tr><th>RWY</th><th>{t('ils.equip')}</th><th>{f.date(iso(from), v.tz, { weekday: 'long', day: 'numeric', month: 'short' })}</th></tr></thead>
          <tbody>
            {rows.map(r => {
              const e = equip.get(r);
              const list = on.filter(o => o.x.rwys.includes(r)).sort((a, b) => b.x.notam.id.localeCompare(a.x.notam.id));
              return (
                <tr key={r} data-ils-rwy={r}>
                  <td className="mono"><b>{r}</b></td>
                  <td>{e ? <span className={`ils-lv lv-${e.level}`} title={e.procs?.join('\n')}>{e.level === 'ils' ? 'ILS (CAT I)' : LEVEL_LABEL[e.level]}</span> : <span className="muted" title={t('ils.noEquipHint')}>—</span>}</td>
                  <td>{list.length ? <div className="ils-xs">{list.map(item)}</div> : <span className="ils-ok">✓ {t('ils.noNotam')}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p className="muted small">{t('ils.noRows')}</p>}
      {loose.length > 0 && (
        <div className="ils-loose"><span className="muted small">{t('ils.noRwy')}</span> <div className="ils-xs">{loose.map(item)}</div></div>
      )}
      <p className="ils-src small muted">
        {eq.src === 'cap' && eq.cap ? <>{t('ils.srcCap', { s: eq.cap.source.replace(/,?\s*from the PDF.*$/i, '') })}{capOld && <span className="tag tag-warn"> {t('ils.capOld')}</span>}</>
          : eq.src === 'manual' ? t('ils.srcManual')
          : eq.state === 'loading' ? t('ils.srcLoading') : t('ils.srcNone')}
        {' '}{t('ils.srcNotam')}
      </p>
      {eq.src !== 'cap' && <Editor v={v} />}
    </div>
  );
}
