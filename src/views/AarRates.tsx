// The user's own arrival rates on the Demand page (1.39): one rate for all hours and/or several rates by period,
// each typed to the minute (UTC or local, as the page shows). A period wins over the single rate; where two overlap
// the one that starts later takes over from its start. Outside them the FAA AAR applies.
import { useState } from 'react';
import { liveRatePeriods, rateAt, type AarPeriod, type DemandAirport } from '../../shared/aadc';
import { useT } from '../i18n';
import { aarSpecOf, usePersist } from '../store';
import { Icon } from '../ui';
import { TimeField } from './TimeField';

const H = 3600_000;

/** Single rate field (beside the other demand controls). */
export function AarSingle({ icao, d }: { icao: string; d: DemandAirport }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const override = prefs.aarOverride[icao] ?? null;
  const set = (n: number | null) => { const next = { ...prefs.aarOverride }; if (n != null && n > 0) next[icao] = n; else delete next[icao]; patch({ aarOverride: next }); };
  return (
    <label className="d-aar-in">
      <span>{t('dc.rateLabel')}</span>
      <input type="number" min={1} max={120} inputMode="numeric" placeholder={`FAA ${d.defaultAar ?? ''}`} value={override ?? ''} data-aar-single
        onChange={e => set(e.target.value ? Number(e.target.value) : null)} />
      {override != null && <button className="linkish small" onClick={() => set(null)}>{t('dc.useFaa')}</button>}
    </label>
  );
}

/** Button that opens the rates-by-period editor, with how many periods are set. */
export function AarPeriodsToggle({ icao, open, onToggle, now }: { icao: string; open: boolean; onToggle: () => void; now: number }) {
  const t = useT();
  const n = liveRatePeriods(usePersist(s => s.prefs.aarPlan?.[icao]), now).length;
  return (
    <button className={`btn btn-sm${open ? ' on' : ''}${n ? ' has' : ''}`} onClick={onToggle} aria-expanded={open} data-aar-toggle>
      {t('dc.aarP.title')}{n ? ` (${n})` : ''}
    </button>
  );
}

/** Editor: one row per period — from, until, rate, remove. */
export function AarPeriods({ icao, d, tz, now }: { icao: string; d: DemandAirport; tz: string; now: number }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const list = liveRatePeriods(prefs.aarPlan?.[icao], now);
  const base = prefs.aarOverride[icao] ?? null;
  const save = (next: AarPeriod[]) => {
    const plan = { ...(prefs.aarPlan ?? {}) };
    if (next.length) plan[icao] = [...next].sort((a, b) => a.from.localeCompare(b.from)); else delete plan[icao];
    patch({ aarPlan: plan });
  };
  const upd = (i: number, p: Partial<AarPeriod>) => save(list.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const add = () => {
    const last = list.length ? Math.max(...list.map(x => Date.parse(x.to))) : null;
    const from = last != null && last > now ? last : Math.floor(now / H) * H;
    const r = rateAt(d, aarSpecOf(prefs, icao), from) ?? d.defaultAar;
    if (r == null) return; // no rate published to start from: use the single field first
    save([...list, { from: new Date(from).toISOString(), to: new Date(from + 2 * H).toISOString(), rate: Math.round(r) }]);
  };
  const elsewhere = base != null ? t('dc.aarP.elseYours', { n: base }) : t('dc.aarP.elseFaa');
  return (
    <div className="d-aarp" data-aar-periods>
      <div className="d-aarp-h">
        <b>{t('dc.aarP.title')}</b>
        <span className="small muted">{t('dc.aarP.help', { x: elsewhere })}</span>
      </div>
      {list.map((p, i) => {
        const a = Date.parse(p.from), b = Date.parse(p.to);
        const past = b <= now;
        return (
          <div key={i} className={`d-aarp-row${past ? ' past' : ''}`} data-aar-row={i}>
            <TimeField id={`aarp-from-${i}`} label={t('dc.aarP.from')} value={a} tz={tz} now={now}
              onChange={ms => upd(i, { from: new Date(ms).toISOString(), to: new Date(b > ms ? b : ms + H).toISOString() })} />
            <TimeField id={`aarp-to-${i}`} label={t('dc.aarP.until')} value={b} tz={tz} now={now} end min={a} rollover={24}
              onChange={ms => upd(i, { to: new Date(ms).toISOString() })} />
            <label className="gdp-f d-aarp-rate">
              <span>{t('dc.aarP.rate')}</span>
              <input type="number" min={1} max={120} inputMode="numeric" value={p.rate || ''} data-aar-rate={i}
                onChange={e => { const n = Number(e.target.value); if (n > 0) upd(i, { rate: n }); }} />
            </label>
            {past && <span className="tag">{t('dc.aarP.past')}</span>}
            <button className="icon-btn" onClick={() => save(list.filter((_, j) => j !== i))} aria-label={t('dc.aarP.remove')} title={t('dc.aarP.remove')} data-aar-remove={i}><Icon.x /></button>
          </div>
        );
      })}
      <div className="row-btns">
        <button className="btn btn-sm" onClick={add} data-aar-add>+ {t('dc.aarP.addRow')}</button>
        {list.length > 0 && <button className="btn btn-sm btn-quiet" onClick={() => save([])}>{t('dc.aarP.clear')}</button>}
      </div>
    </div>
  );
}

/** Short wording of where the analysed rate comes from. */
export function useOwnRateLabel(icao: string | null, now: number): string | null {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  if (!icao) return null;
  const n = liveRatePeriods(prefs.aarPlan?.[icao], now).length;
  const base = prefs.aarOverride[icao] ?? null;
  if (n) return base != null ? t('dc.yourRatesBase', { n: base }) : t('dc.yourRates');
  return base != null ? t('dc.yourRate', { n: base }) : null;
}
