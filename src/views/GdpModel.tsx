// GDP model: program window, rate and ATFMPM scope tier applied to the FAA AADC arrivals; ration by original
// ETA; impact classified with the GDP evaluator's table. A planning model — FSM remains the system of record.
import { useEffect, useMemo, useState } from 'react';
import { periods, type DemandAirport } from '../../shared/aadc';
import { impactOf, modelGdp, modelPeriods, parseScope, parseTiers, popupsFor, type GdpParams, type GdpResult, type GdpTiers } from '../../shared/gdp';
import { useT } from '../i18n';
import { usePersist, type GdpForm } from '../store';
import { Disclosure, Icon, useFmt } from '../ui';
import { DemandChart, seriesFor } from './Demand';

const H = 3600_000;
export interface TiersResp { configured: boolean; tiers: GdpTiers; error?: string }
let tiersReq: Promise<TiersResp> | null = null;
const loadTiers = (fresh = false) => {
  if (!tiersReq || fresh) {
    tiersReq = fetch('/api/tiers')
      .then(async r => {
        if (!r.ok) return { configured: false, tiers: {}, error: `HTTP ${r.status}` };
        const j = await r.json();
        return { configured: Boolean(j.configured), tiers: parseTiers(j.tiers ?? {}), error: j.error };
      })
      .catch(e => ({ configured: false, tiers: {}, error: e instanceof Error ? e.message : String(e) }));
  }
  return tiersReq;
};

export function useTiers() {
  const [t, setT] = useState<TiersResp | null>(null);
  useEffect(() => { let on = true; loadTiers().then(x => on && setT(x)); return () => { on = false; }; }, []);
  return t;
}

/** Starting point: the first hour from now above the arrival rate, until demand drops back (at least 2 h), at the AAR. */
function defaultForm(d: DemandAirport, now: number, override: number | null, tiers: GdpTiers | null, icao: string): GdpForm {
  const hrs = periods(d, 60, override);
  const nowH = Math.floor(now / H) * H;
  const future = hrs.filter(p => Date.parse(p.start) >= nowH);
  const i0 = future.findIndex(p => p.over > 0);
  const startMs = i0 >= 0 ? Date.parse(future[i0].start) : nowH + H;
  let endMs = startMs + 2 * H;
  if (i0 >= 0) { let j = i0; while (j + 1 < future.length && future[j + 1].over > 0) j++; endMs = Math.max(endMs, Date.parse(future[j].start) + H); }
  const aar = hrs.find(p => Date.parse(p.start) === startMs)?.cap ?? override ?? d.defaultAar ?? 30;
  const tier = tiers?.[icao]?.[0] ?? null;
  return { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), rate: Math.round(aar), byHour: {}, tier: tier?.name ?? null, scopeText: tier?.scope ?? '', popups: 0 };
}

export function GdpModel({ icao, d, tz, now, override, gran }: { icao: string; d: DemandAirport; tz: string; now: number; override: number | null; gran: 15 | 30 | 60 }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const tiersResp = useTiers();
  const tiers = tiersResp?.tiers?.[icao] ?? [];
  const stored = prefs.gdpForm[icao];
  const form: GdpForm = stored ?? defaultForm(d, now, override, tiersResp?.tiers ?? null, icao);
  const set = (p: Partial<GdpForm>) => patch({ gdpForm: { ...prefs.gdpForm, [icao]: { ...form, ...p } } });
  const [picked, setPicked] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [sortBy, setSortBy] = useState<'eta' | 'delay'>('delay');

  const start = Date.parse(form.start), end = Date.parse(form.end);
  const progHours = Array.from({ length: Math.max(0, Math.round((end - start) / H)) }, (_, i) => start + i * H);
  const rateAt = (h: number) => form.byHour[new Date(h).toISOString()] ?? form.rate;
  const faaAt = (h: number) => d.rates.find(r => Date.parse(r.start) === h)?.aar ?? d.defaultAar ?? null;
  const aarAt = (h: number) => override ?? faaAt(h);
  const tierScope = tiers.find(x => x.name === form.tier)?.scope ?? null;
  const scopeText = form.tier && !stored ? tierScope ?? form.scopeText : form.scopeText;
  const edited = tierScope != null && scopeText.trim().replace(/\s+/g, ' ') !== tierScope.trim().replace(/\s+/g, ' ');
  const scope = useMemo(() => parseScope(scopeText), [scopeText]);
  const level = form.popupLevel ?? (form.popups > 0 ? 'custom' : 'none');
  const pct = level === 'low' || level === 'medium' || level === 'high' ? prefs.popupPct[level] : null;
  const params: GdpParams = { start, end, rates: progHours.map(rateAt), afterRate: aarAt, popups: level === 'custom' ? form.popups : 0, popupShare: pct != null ? pct / 100 : null, scope, now };
  const r: GdpResult | null = useMemo(() => (end > start && scopeText.trim() ? modelGdp(d, params) : null), [d, form, scopeText, override, prefs.popupPct, Math.floor(now / 60_000)]);
  const popupsPerHour = popupsFor(params, form.rate);
  const popupText = level === 'none' ? t('gdp.pu.none') : level === 'custom' ? t('gdp.pu.customText', { n: form.popups }) : t('gdp.pu.levelText', { l: t(`gdp.pu.${level}`), p: pct ?? 0, n: popupsPerHour });
  const impact = impactOf(r?.avgDelay ?? null);

  // data window and selectable hours
  const dataStart = d.buckets.length ? Math.floor(Date.parse(d.buckets[0].start) / H) * H : Math.floor(now / H) * H;
  const dataEnd = d.buckets.length ? Math.ceil((Date.parse(d.buckets[d.buckets.length - 1].start) + 15 * 60_000) / H) * H : dataStart + 12 * H;
  const hourList: number[] = [];
  for (let h = Math.max(dataStart, Math.floor(now / H) * H - 2 * H); h <= dataEnd + 4 * H; h += H) hourList.push(h);
  const z = (ms: number) => f.time(new Date(ms).toISOString(), tz);
  const zEnd = (ms: number) => f.time(new Date(ms - 60_000).toISOString(), tz); // 2359Z style
  const zone = tz === 'UTC' ? '' : f.zone(form.start, tz);

  const chartTo = Math.max(dataEnd, r?.lastSlot != null ? Math.ceil((r.lastSlot + 1) / H) * H : 0);
  const list = useMemo(() => (r ? modelPeriods(r, params, gran, dataStart, chartTo, now, aarAt) : []), [r, gran, dataStart, chartTo]);
  const series = seriesFor('status', d, list, t).map(s => (s.key === 'edct' ? { ...s, label: t('gdp.st.controlled') } : s));
  const pickedP = picked != null ? list[picked] : null;

  const tierLabel = form.tier ? `${form.tier}${edited ? ` (${t('gdp.edited')})` : ''}` : t('gdp.custom');
  const rateText = (() => {
    const segs: Array<{ from: number; to: number; rate: number }> = [];
    for (const h of progHours) { const v = rateAt(h); const last = segs[segs.length - 1]; if (last && last.rate === v) last.to = h + H; else segs.push({ from: h, to: h + H, rate: v }); }
    return segs.length <= 1 ? String(segs[0]?.rate ?? form.rate) : segs.map(s => `${s.rate} (${z(s.from)}–${zEnd(s.to)})`).join(', ');
  })();
  const summary = r ? t('gdp.summary', {
    a: icao, tier: tierLabel, s: z(start), e: zEnd(end), z: zone ? ` ${zone}` : '', rate: rateText, n: r.controlled,
    avg: r.avgDelay != null ? Math.round(r.avgDelay) : 0, lvl: impact ? t(`gdp.lvl.${impact.name}`) : '—', max: r.maxDelay,
  }) + ` ${t('gdp.summaryPopups', { x: popupText })}` + (r.spill ? ` ${t('gdp.summarySpill', { n: r.spill, e: zEnd(end) })}` : '') + ` ${t('gdp.summaryModel')}` : '';

  const shown = r ? r.flights.filter(x => x.controlled).filter(x => !pickedP || ((x.slot ?? x.eta) >= Date.parse(pickedP.start) && (x.slot ?? x.eta) < Date.parse(pickedP.start) + pickedP.minutes * 60_000)) : [];
  shown.sort((a, b) => (sortBy === 'delay' ? b.delay - a.delay || a.eta - b.eta : a.eta - b.eta));
  const hm = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;

  return (
    <div className="gdp">
      <div className="gdp-form" role="group" aria-label={t('gdp.inputs')}>
        <label className="gdp-f">
          <span>{t('gdp.start')}</span>
          <select value={start} onChange={e => { const s = Number(e.target.value); set({ start: new Date(s).toISOString(), end: new Date(Math.max(s + H, end)).toISOString() }); }}>
            {hourList.map(h => <option key={h} value={h}>{z(h)}</option>)}
          </select>
        </label>
        <label className="gdp-f">
          <span>{t('gdp.end')}</span>
          <select value={end} onChange={e => set({ end: new Date(Number(e.target.value)).toISOString() })}>
            {hourList.filter(h => h > start).concat([hourList[hourList.length - 1] + H]).map(h => <option key={h} value={h}>{zEnd(h)}</option>)}
          </select>
        </label>
        <label className="gdp-f">
          <span>{t('gdp.rate')}</span>
          <input type="number" min={1} max={120} inputMode="numeric" value={form.rate} onChange={e => { const n = Number(e.target.value); if (n > 0) set({ rate: n }); }} />
        </label>
        <label className="gdp-f">
          <span>{t('gdp.tier')}</span>
          <select value={form.tier ?? ''} onChange={e => { const name = e.target.value || null; const tr = tiers.find(x => x.name === name); set({ tier: name, scopeText: tr?.scope ?? scopeText }); }}>
            {tiers.map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
            <option value="">{t('gdp.custom')}</option>
          </select>
        </label>
        <label className="gdp-f">
          <span>{t('gdp.popups')}</span>
          <select value={level} onChange={e => set({ popupLevel: e.target.value as GdpForm['popupLevel'], popups: e.target.value === 'custom' ? Math.max(1, form.popups) : form.popups })}>
            <option value="none">{t('gdp.pu.none')}</option>
            {(['low', 'medium', 'high'] as const).map(k => <option key={k} value={k}>{t(`gdp.pu.${k}`)} ({prefs.popupPct[k]} %)</option>)}
            <option value="custom">{t('gdp.pu.custom')}</option>
          </select>
        </label>
        {level === 'custom' && (
          <label className="gdp-f sm">
            <span>{t('gdp.pu.perHour')}</span>
            <input type="number" min={0} max={30} inputMode="numeric" value={form.popups} onChange={e => set({ popups: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        )}
        {level !== 'none' && level !== 'custom' && <span className="small muted gdp-pu-n">{t('gdp.pu.held', { n: popupsPerHour, r: form.rate })}</span>}
        <button className="btn btn-sm btn-quiet" onClick={() => patch({ gdpForm: Object.fromEntries(Object.entries(prefs.gdpForm).filter(([k]) => k !== icao)) })}>{t('gdp.resetForm')}</button>
      </div>
      <div className="gdp-scope">
        <label>
          <span className="small">{t('gdp.facilities')}{edited && <span className="tag tag-warn">{t('gdp.edited')}</span>}</span>
          <textarea rows={2} value={scopeText} onChange={e => set({ scopeText: e.target.value })} spellCheck={false} aria-label={t('gdp.facilities')} />
        </label>
        {edited && <button className="btn btn-sm" onClick={() => set({ scopeText: tierScope! })}>{t('gdp.resetTier')}</button>}
        <p className="small muted">
          {tiersResp == null ? t('loading') : tiersResp.configured ? t('gdp.tiersSource') : t('gdp.tiersMissing')}
          {tiersResp?.error ? ` (${tiersResp.error})` : ''} {t('gdp.scopeHelp')}
        </p>
      </div>
      <Disclosure summary={t('gdp.pu.levels')}>
        <div className="gdp-hours">
          {(['low', 'medium', 'high'] as const).map(k => (
            <label key={k} className="gdp-f sm">
              <span>{t(`gdp.pu.${k}`)} (%)</span>
              <input type="number" min={0} max={100} inputMode="numeric" value={prefs.popupPct[k]} onChange={e => { const n = Number(e.target.value); if (n >= 0 && n <= 100) patch({ popupPct: { ...prefs.popupPct, [k]: n } }); }} />
            </label>
          ))}
          <button className="btn btn-sm btn-quiet" onClick={() => patch({ popupPct: { low: 5, medium: 10, high: 20 } })}>{t('gdp.pu.resetLevels')}</button>
        </div>
        <p className="small muted">{t('gdp.pu.help')}</p>
      </Disclosure>
      {progHours.length > 1 && (
        <Disclosure summary={t('gdp.byHour')}>
          <div className="gdp-hours">
            {progHours.map(h => (
              <label key={h} className="gdp-f sm">
                <span>{z(h)}</span>
                <input type="number" min={1} max={120} inputMode="numeric" value={rateAt(h)} onChange={e => { const n = Number(e.target.value); const k = new Date(h).toISOString(); const next = { ...form.byHour }; if (n > 0 && n !== form.rate) next[k] = n; else delete next[k]; set({ byHour: next }); }} />
              </label>
            ))}
          </div>
        </Disclosure>
      )}

      {!r && <p className="note warn">{t('gdp.needScope')}</p>}
      {r && (
        <div className="d-body">
          <div className="d-chartbox">
            <DemandChart list={list} series={series} frame={[start, end]} now={now} tz={tz} onPick={setPicked} picked={picked} override={form.rate}
              title={t('gdp.chartTitle', { a: icao, s: z(start), e: zEnd(end), z: zone })} rateLabel={t('gdp.rateShort')} rateLegend={t('gdp.rateLine')} frameLegend={t('gdp.windowLegend')} />
          </div>
          <section className="d-analysis gdp-res" aria-label={t('gdp.results')}>
            <h3>{t('gdp.resultsFor', { s: z(start), e: zEnd(end), z: zone, tier: tierLabel })}</h3>
            <div className="d-kpis">
              <div className="d-kpi"><span className="eyebrow">{t('gdp.controlled')}</span><b>{r.controlled}</b><small>{t('gdp.ofInWindow', { n: r.inWindow })}</small></div>
              <div className={`d-kpi imp-${impact?.tone ?? 'ok'}`}><span className="eyebrow">{t('gdp.avg')}</span><b>{r.avgDelay != null ? `${Math.round(r.avgDelay)} min` : '—'}</b><small>{impact ? <span className={`imp imp-${impact.tone}`}>{t(`gdp.lvl.${impact.name}`)}</span> : '—'}</small></div>
              <div className="d-kpi"><span className="eyebrow">{t('gdp.total')}</span><b>{hm(r.totalDelay)}</b><small>{t('gdp.totalMin', { n: r.totalDelay })}</small></div>
              <div className={`d-kpi${r.maxDelay >= 120 ? ' over' : ''}`}><span className="eyebrow">{t('gdp.max')}</span><b>{r.maxDelay} min</b><small>{r.flights.filter(x => x.controlled && x.delay >= 60).length} ≥ 60 min</small></div>
            </div>
            <ul className="d-points">
              <li>{t('gdp.exempt', { a: r.exempt.airborne, s: r.exempt.scope, l: r.exempt.arrived })}</li>
              {r.spill > 0 ? <li className="warn">{t('gdp.spill', { n: r.spill, e: zEnd(end), x: r.lastSlot != null ? z(r.lastSlot) : '—' })}</li> : <li>{t('gdp.noSpill', { e: zEnd(end) })}</li>}
              {r.byCenter.length > 0 && <li>{t('gdp.topCenters')}: {r.byCenter.slice(0, 5).map(g => `${g.name} ${g.controlled} (${Math.round(g.avg)} min)`).join(' · ')}</li>}
              {r.warnings.filter(w => w.code !== 'spill').map(w => (
                <li key={w.code} className={['existing', 'statusDiff', 'beyondData', 'unplaced', 'unknownCodes'].includes(w.code) ? 'warn' : 'muted'}>
                  {t(`gdp.w.${w.code}`, { n: w.n ?? 0, x: w.code === 'beyondData' && w.x ? zEnd(Date.parse(w.x) + 60_000) : w.x ?? '' })}
                </li>
              ))}
            </ul>
            <div className="gdp-summary">
              <p className="mono small">{summary}</p>
              <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(summary).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}>
                <Icon.copy />{copied ? t('gdp.copied') : t('gdp.copy')}
              </button>
            </div>
            <p className="small muted">{t('gdp.method')}</p>
          </section>
        </div>
      )}
      {r && (
        <>
          <Disclosure summary={<>{t('gdp.hourTable')} ({r.hours.length})</>}>
            <div className="scroll">
              <table className="xwtab d-htab">
                <thead><tr><th>{t('dc.hour')}</th><th className="num">{t('gdp.origDemand')}</th><th className="num">{t('gdp.rateCol')}</th><th className="num">{t('gdp.planned')}</th><th className="num">{t('gdp.controlledCol')}</th><th className="num">{t('gdp.avgCol')}</th></tr></thead>
                <tbody>
                  {r.hours.map(h => (
                    <tr key={h.start} className={h.start >= end ? 'after' : ''}>
                      <td className="mono">{z(h.start)}{h.start >= end ? ` · ${t('gdp.after')}` : ''}</td>
                      <td className="num"><b>{h.demand}</b></td><td className="num">{h.rate ?? '—'}</td><td className="num">{h.planned}</td>
                      <td className="num">{h.controlled || ''}</td><td className="num">{h.avgDelay != null ? Math.round(h.avgDelay) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Disclosure>
          <Disclosure summary={<>{t('gdp.groups')}</>}>
            <div className="gdp-groups">
              {([['gdp.byCenter', r.byCenter], ['gdp.byAirline', r.byAirline.slice(0, 12)]] as const).map(([k, rows]) => (
                <div key={k} className="scroll">
                  <table className="xwtab">
                    <thead><tr><th>{t(k)}</th><th className="num">{t('gdp.controlledCol')}</th><th className="num">{t('gdp.totalCol')}</th><th className="num">{t('gdp.avgCol')}</th></tr></thead>
                    <tbody>{rows.map(g => <tr key={g.name}><td className="mono">{g.name}</td><td className="num">{g.controlled}</td><td className="num">{g.delay}</td><td className="num">{Math.round(g.avg)}</td></tr>)}</tbody>
                  </table>
                </div>
              ))}
            </div>
          </Disclosure>
          <Disclosure summary={<>{t('gdp.flights')} ({shown.length}){pickedP ? ` · ${z(Date.parse(pickedP.start))}` : ''}</>} open={picked != null}>
            <div className="row-gap">
              <span className="small muted">{t('gdp.sort')}</span>
              <button className={`btn btn-sm${sortBy === 'delay' ? ' on' : ''}`} onClick={() => setSortBy('delay')}>{t('gdp.sortDelay')}</button>
              <button className={`btn btn-sm${sortBy === 'eta' ? ' on' : ''}`} onClick={() => setSortBy('eta')}>{t('gdp.sortEta')}</button>
              {pickedP && <button className="linkish small" onClick={() => setPicked(null)}>{t('gdp.allFlights')}</button>}
            </div>
            <div className="scroll">
              <table className="xwtab d-ftab gdp-ftab">
                <thead><tr><th>{t('dc.flight')}</th><th>{t('dc.origin')}</th><th>{t('gdp.center')}</th><th>ETD</th><th>{t('gdp.edct')}</th><th>ETA</th><th>{t('gdp.slot')}</th><th className="num">{t('gdp.delay')}</th></tr></thead>
                <tbody>
                  {shown.map((x, i) => (
                    <tr key={x.acid + i}>
                      <td className="mono"><b>{x.acid}</b> <span className="muted">{x.type}</span></td><td className="mono">{x.origin}</td><td className="mono">{x.center}</td>
                      <td className="mono">{x.etdRaw}</td><td className="mono">{x.edct != null ? z(x.edct) : '—'}</td>
                      <td className="mono">{z(x.eta)}</td><td className="mono">{x.slot != null ? z(x.slot) : '—'}</td><td className="num"><b>{x.delay}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Disclosure>
        </>
      )}
    </div>
  );
}
