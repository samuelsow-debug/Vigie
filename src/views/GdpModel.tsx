// GDP model: program window, rate and ATFMPM scope tier applied to the FAA AADC arrivals with FSM's logic as far as
// public data allows (shared/gdp.ts): ration by schedule (Vigie's ETA log stands in for the IGTA), time-outs, UDP
// reserved slots, "as of" the advisory's ADL time; an advisory can be pasted to set it up and compare. Impact uses
// the GDP evaluator's table. A planning model — FSM remains the system of record.
import { useEffect, useMemo, useState } from 'react';
import { activeUpdate, datedAdvisory, comparePrograms, distanceTrial, isTrialTier, formScope, publishedTiers, type GdpUpdate } from '../../shared/gdpPolicy';
import { ScopeNotice, ScopeComparison, useProgramExemptions } from './GdpScope';
import { capacityBetween, hasOwnRate, ownRateAt, periods, type AarSpec, type DemandAirport } from '../../shared/aadc';
import { calibratePopups, impactOf, modelGdp, modelPeriods, parseScope, parseTiers, popupsFor, UDP_DEFAULTS, type GdpParams, type GdpResult, type GdpTiers } from '../../shared/gdp';
import { parseAdvisory, sameAirport } from '../../shared/advisory';
import { modelTimes } from '../../shared/etaLog';
import { loadEtaLog, useEtaLogs } from '../etaStore';
import { useT } from '../i18n';
import { usePersist, type GdpForm } from '../store';
import { Disclosure, Icon, useFmt } from '../ui';
import { AarByHour, programHours } from './AarByHour';
import { DemandChart, seriesFor } from '../components/DemandChart';
import { TierBuildUp } from './TierBuildUp';
import { TimeField } from './TimeField';

const H = 3600_000;
export interface TiersResp { configured: boolean; tiers: GdpTiers; update?: GdpUpdate; updateError?: boolean; error?: string }
let tiersReq: Promise<TiersResp> | null = null;
const loadTiers = (fresh = false) => {
  if (!tiersReq || fresh) {
    tiersReq = fetch('/api/tiers')
      .then(async r => {
        if (!r.ok) return { configured: false, tiers: {}, error: `HTTP ${r.status}` };
        const j = await r.json();
        return { configured: Boolean(j.configured), tiers: parseTiers(j.tiers ?? {}), update: j.update, updateError: j.updateError, error: j.error };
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

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
/** What a pop-up would get, hour by hour: "22Z 24 · 23Z 31…" (minutes; the delay limit when no reserved slot is near). */
function popupDelayText(r: GdpResult, z: (ms: number) => string) {
  return r.popups.filter(x => x.delay != null).map(x => `${z(x.hour)} ${x.delay}${x.limited ? '*' : ''}`).join(' · ');
}

/** Starting point: the first hour from now above the arrival rate, until demand drops back (at least 2 h), at the AAR. */
function defaultForm(d: DemandAirport, now: number, spec: AarSpec, response: TiersResp | null, icao: string): GdpForm {
  const hrs = periods(d, 60, spec);
  const nowH = Math.floor(now / H) * H;
  const future = hrs.filter(p => Date.parse(p.start) >= nowH);
  const i0 = future.findIndex(p => p.over > 0);
  const startMs = i0 >= 0 ? Date.parse(future[i0].start) : nowH + H;
  let endMs = startMs + 2 * H;
  if (i0 >= 0) { let j = i0; while (j + 1 < future.length && future[j + 1].over > 0) j++; endMs = Math.max(endMs, Date.parse(future[j].start) + H); }
  const aar = hrs.find(p => Date.parse(p.start) === startMs)?.cap ?? ownRateAt(spec, startMs) ?? d.defaultAar ?? 0; // no published rate: the user enters one
  const update = activeUpdate(response?.update, icao, startMs);
  const tier = publishedTiers(response?.tiers[icao] ?? [], icao, update)[0] ?? null;
  return { followTier: true, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), rate: Math.round(aar), byHour: {}, tier: tier?.name ?? null, scopeText: tier?.scope ?? '', popups: 0 };
}

export function GdpModel({ icao, d, tz, now, spec, gran }: { icao: string; d: DemandAirport; tz: string; now: number; spec: AarSpec; gran: 15 | 30 | 60 }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const tiersResp = useTiers();
  const original = tiersResp?.tiers?.[icao] ?? [];
  const stored = prefs.gdpForm[icao];
  const form: GdpForm = useMemo(() => stored ?? defaultForm(d, now, spec, tiersResp, icao), [stored, d, Math.floor(now / H), spec, tiersResp, icao]);
  const set = (p: Partial<GdpForm>) => patch({ gdpForm: { ...prefs.gdpForm, [icao]: { ...form, ...p } } });
  const [picked, setPicked] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [sortBy, setSortBy] = useState<'eta' | 'delay'>('delay');
  const [advOpen, setAdvOpen] = useState(false);
  const [advText, setAdvText] = useState('');
  const [advMsg, setAdvMsg] = useState<string | null>(null);
  const [calMsg, setCalMsg] = useState<string | null>(null);
  // Vigie's ETA log for this airport: first ETA seen (schedule order) and last ETA before control
  const demo = prefs.demo;
  useEffect(() => { if (!demo) loadEtaLog(icao); }, [icao, demo]);
  const etaLog = useEtaLogs(s => s.logs[icao]);
  const times = useMemo(() => modelTimes(demo ? undefined : etaLog), [etaLog, demo]);

  const start = Date.parse(form.start), end = Date.parse(form.end);
  // clock hours of the program (the first and last may be partial): the model takes one rate per clock hour
  const progHours = programHours(start, end);
  const rateAt = (h: number) => form.byHour[new Date(h).toISOString()] ?? form.rate;
  const faaAt = (h: number) => d.rates.find(r => Date.parse(r.start) === h)?.aar ?? d.defaultAar ?? null;
  // after the program: the user's rates (by period, to the minute, rounded per hour) else the FAA AAR
  const aarAt = (h: number) => (hasOwnRate(spec) ? (c => (c == null ? null : Math.round(c)))(capacityBetween(d, spec, h, h + H)) : faaAt(h));
  const update = useMemo(() => activeUpdate(tiersResp?.update, icao, start), [tiersResp, icao, start]);
  const tiers = publishedTiers(original, icao, update);
  const { preset: tierScope, text: scopeText, edited, retired, missing } = formScope(form, tiers, original, icao, update);
  const exemptions = useProgramExemptions(icao, update, start, end);
  const applyTrial = distanceTrial(update) && isTrialTier(form.tier) && !edited && !missing;
  const chooseTier = (tier: string | null) => {
    const preset = tiers.find(x => x.name === tier);
    set({ tier, scopeText: preset?.scope ?? scopeText, followTier: !!preset });
  };
  const scope = useMemo(() => parseScope(scopeText), [scopeText]);
  const level = form.popupLevel ?? (form.popups > 0 ? 'custom' : 'none');
  const lv = prefs.popupPctBy?.[icao] ?? prefs.popupPct; // this airport's levels, else the general ones
  const ownLv = prefs.popupPctBy?.[icao] != null;
  const pct = level === 'low' || level === 'medium' || level === 'high' ? lv[level] : null;
  const afterMode = form.afterMode ?? 'aar';
  const lastRate = rateAt(progHours[progHours.length - 1] ?? Math.floor(start / H) * H);
  // after the program: flights pushed past the end land at the airport's AAR (default), or keep getting slots at the
  // last program rate — then only the program's flights take them (arrivals due after the end are outside it)
  const afterAt = (h: number) => (afterMode === 'aar' ? aarAt(h) : lastRate);
  const asOf = form.asOf ? Date.parse(form.asOf) : null;
  const targetMult = form.targetMult ?? UDP_DEFAULTS.targetMult, delayLimit = form.delayLimit ?? UDP_DEFAULTS.delayLimit;
  const params: GdpParams = { individual: applyTrial ? exemptions.matches : undefined, start, end, rates: progHours.map(rateAt), afterRate: afterAt, beforeRate: aarAt, popups: level === 'custom' ? form.popups : 0, popupShare: pct != null ? pct / 100 : null, scope, now,
    orderEta: times.order, preEta: times.pre, asOf, targetMult, delayLimit, afterProgramOnly: afterMode === 'program' };
  const r: GdpResult | null = useMemo(() => (end > start && !missing && scopeText.trim() && progHours.every(h => rateAt(h) > 0) ? modelGdp(d, params) : null), [d, form, scopeText, spec, lv, times, missing, applyTrial, exemptions.matches, Math.floor(now / 60_000)]);
  const comparisons = useMemo(() => update && icao === 'CYYZ' && end > start ? comparePrograms(d, params, tiers) : [],
    [d, form, spec, lv, times, update, icao, Math.floor(now / 60_000)]);
  const adv = form.adv ?? null;
  const applyAdv = () => {
    const a = parseAdvisory(advText, new Date(now));
    if (!a) { setAdvMsg(t('gdp.adv.bad')); return; }
    if (!sameAirport(a, icao)) { setAdvMsg(t('gdp.adv.other', { a: a.airport ?? '?', b: icao })); return; }
    set({
      ...datedAdvisory(a, original, icao, tiersResp?.update), followTier: false,
      asOf: a.adl, delayLimit: a.delayLimit ?? form.delayLimit,
      adv: { number: a.number, proposed: a.proposed, adl: a.adl, mode: a.mode, avg: a.avgDelay, max: a.maxDelay, limit: a.delayLimit, start: a.start, end: a.end },
    });
    setAdvOpen(false); setAdvText(''); setAdvMsg(null);
  };
  const popupsPerHour = popupsFor(params, form.rate);
  const popupText = level === 'none' ? t('gdp.pu.none') : level === 'custom' ? t('gdp.pu.customText', { n: form.popups }) : t('gdp.pu.levelText', { l: t(`gdp.pu.${level}`), p: pct ?? 0, n: popupsPerHour });
  const impact = impactOf(r?.avgDelay ?? null);

  // data window and selectable hours
  const dataStart = d.buckets.length ? Math.floor(Date.parse(d.buckets[0].start) / H) * H : Math.floor(now / H) * H;
  const dataEnd = d.buckets.length ? Math.ceil((Date.parse(d.buckets[d.buckets.length - 1].start) + 15 * 60_000) / H) * H : dataStart + 12 * H;
  const z = (ms: number) => f.time(new Date(ms).toISOString(), tz);
  const zEnd = (ms: number) => f.time(new Date(ms - 60_000).toISOString(), tz); // 2359Z style
  const zone = tz === 'UTC' ? '' : f.zone(form.start, tz);

  const chartTo = Math.max(dataEnd, r?.lastSlot != null ? Math.ceil((r.lastSlot + 1) / H) * H : 0);
  const list = useMemo(() => (r ? modelPeriods(r, params, gran, dataStart, chartTo, now, aarAt) : []), [r, gran, dataStart, chartTo]);
  const series = seriesFor('status', d, list, t).map(s => (s.key === 'edct' ? { ...s, label: t('gdp.st.controlled') } : s));
  const pickedP = picked != null ? list[picked] : null;

  const tierLabel = form.tier && !retired && !missing ? `${form.tier}${edited ? ` (${t('gdp.edited')})` : ''}` : t('gdp.custom');
  const rateText = (() => {
    const segs: Array<{ from: number; to: number; rate: number }> = [];
    for (const h of progHours) {
      const v = rateAt(h), from = Math.max(h, start), to = Math.min(h + H, end);
      const last = segs[segs.length - 1];
      if (last && last.rate === v) last.to = to; else segs.push({ from, to, rate: v });
    }
    return segs.length <= 1 ? String(segs[0]?.rate ?? form.rate) : segs.map(s => `${s.rate} (${z(s.from)}–${zEnd(s.to)})`).join(', ');
  })();
  const summary = r ? t('gdp.summary', {
    a: icao, tier: tierLabel, s: z(start), e: zEnd(end), z: zone ? ` ${zone}` : '', rate: rateText, n: r.controlled,
    avg: r.avgDelay != null ? Math.round(r.avgDelay) : 0, lvl: impact ? t(`gdp.lvl.${impact.name}`) : '—', max: r.maxDelay,
  }) + ` ${t('gdp.summaryPopups', { x: popupText })}` + (r.spill ? ` ${t('gdp.summarySpill', { n: r.spill, e: zEnd(end) })}` : '') + (r.individual.length ? ' ' + t('sc.count', { n: r.individual.length }) + '.' : '') + ` ${t('gdp.summaryModel')}` : '';

  const shown = r ? r.flights.filter(x => x.controlled).filter(x => !pickedP || ((x.slot ?? x.erta) >= Date.parse(pickedP.start) && (x.slot ?? x.erta) < Date.parse(pickedP.start) + pickedP.minutes * 60_000)) : [];
  shown.sort((a, b) => (sortBy === 'delay' ? b.delay - a.delay || a.erta - b.erta : a.erta - b.erta));
  const hasCta = shown.some(x => x.cta != null);
  const hm = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;

  return (
    <div className="gdp">
      <div className="gdp-advbar">
        <button className={`btn btn-sm${advOpen ? ' on' : ''}`} data-adv-open aria-expanded={advOpen} onClick={() => { setAdvOpen(!advOpen); setAdvMsg(null); }}>{t('gdp.adv.paste')}</button>
        {adv && <span className="small muted" data-adv-ref>{t('gdp.adv.from', { n: adv.number ?? '—', k: adv.proposed ? t('gdp.adv.proposed') : t('gdp.adv.issued'), t: adv.adl ? z(Date.parse(adv.adl)) : '—' })} <button className="linkish small" onClick={() => set({ adv: null })}>{t('gdp.adv.forget')}</button></span>}
      </div>
      {advOpen && (
        <div className="gdp-adv" data-adv-panel>
          <textarea rows={6} value={advText} onChange={e => setAdvText(e.target.value)} placeholder={t('gdp.adv.ph')} aria-label={t('gdp.adv.paste')} spellCheck={false} />
          <div className="row-gap">
            <button className="btn btn-sm mail-pri" data-adv-apply onClick={applyAdv} disabled={!advText.trim()}>{t('gdp.adv.apply')}</button>
            <span className="small muted">{t('gdp.adv.help')}</span>
          </div>
          {advMsg && <p className="note warn small">{advMsg}</p>}
        </div>
      )}
      <div className="gdp-form" role="group" aria-label={t('gdp.inputs')}>
        <TimeField id="start" label={t('gdp.start')} value={start} tz={tz} now={now} onChange={s => set({ start: new Date(s).toISOString(), end: new Date(end > s ? end : s + H).toISOString() })} />
        <TimeField id="end" label={t('ge.endUntil')} value={end} tz={tz} now={now} end min={start} onChange={e => set({ end: new Date(e).toISOString() })} />
        <label className="gdp-f">
          <span>{t('gdp.rate')}</span>
          <input type="number" min={1} max={120} inputMode="numeric" value={form.rate || ''} aria-invalid={form.rate > 0 ? undefined : true} onChange={e => { const n = Number(e.target.value); if (n > 0) set({ rate: n }); }} />
        </label>
        <label className="gdp-f">
          <span>{t('gdp.tier')}</span>
          <select value={retired ? '' : form.tier ?? ''} onChange={e => chooseTier(e.target.value || null)}>
            {tiers.map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
            <option value="">{t('gdp.custom')}</option>
          </select>
        </label>
        <label className="gdp-f">
          <span>{t('gdp.popups')}</span>
          <select value={level} onChange={e => set({ popupLevel: e.target.value as GdpForm['popupLevel'], popups: e.target.value === 'custom' ? Math.max(1, form.popups) : form.popups })}>
            <option value="none">{t('gdp.pu.none')}</option>
            {(['low', 'medium', 'high'] as const).map(k => <option key={k} value={k}>{t(`gdp.pu.${k}`)} ({lv[k]} %)</option>)}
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
        <label className="gdp-f">
          <span>{t('gdp.afterSel')}</span>
          <select data-gdp-after value={afterMode} onChange={e => set({ afterMode: e.target.value as 'program' | 'aar' })}>
            <option value="aar">{t('gdp.after.aar')}</option>
            <option value="program">{t('gdp.after.program', { r: lastRate })}</option>
          </select>
        </label>
        <label className="gdp-f">
          <span>{t('gdp.asOf')}</span>
          <select data-asof value={asOf != null ? 'adl' : 'now'} onChange={e => set({ asOf: e.target.value === 'adl' ? (adv?.adl ?? new Date(Math.floor((now - 30 * 60_000) / 60_000) * 60_000).toISOString()) : null })}>
            <option value="now">{t('gdp.asOf.now')}</option>
            <option value="adl">{t('gdp.asOf.adl')}</option>
          </select>
        </label>
        {asOf != null && <TimeField id="asof" label={t('gdp.asOf.time')} value={asOf} tz={tz} now={now} onChange={v => set({ asOf: new Date(v).toISOString() })} />}
        <button className="btn btn-sm btn-quiet" onClick={() => { exemptions.save([]); patch({ gdpForm: Object.fromEntries(Object.entries(prefs.gdpForm).filter(([k]) => k !== icao)) }); }}>{t('gdp.resetForm')}</button>
      </div>
      <div className="gdp-scope">
        <label>
          <span className="small">{t('gdp.facilities')}{edited && <span className="tag tag-warn">{t('gdp.edited')}</span>}</span>
          <textarea rows={2} value={scopeText} onChange={e => set({ scopeText: e.target.value, followTier: false })} spellCheck={false} aria-label={t('gdp.facilities')} />
        </label>
        {edited && <button className="btn btn-sm" onClick={() => set({ scopeText: tierScope!, followTier: true })}>{t('gdp.resetTier')}</button>}
        <TierBuildUp tiers={tiers} selected={form.tier} onSelect={chooseTier} />
        <p className="small muted">
          {tiersResp == null ? t('loading') : update ? t('sc.source') : tiersResp.configured ? t('gdp.tiersSource') : t('gdp.tiersMissing')}
          {tiersResp?.error ? ` (${tiersResp.error})` : ''} {t('gdp.scopeHelp')}
        </p>
      </div>
      <ScopeNotice icao={icao} update={update} tier={edited && !missing ? 'custom' : form.tier} data={exemptions} applied={r?.individual ?? []}
        missing={missing} retired={retired} error={!!(tiersResp?.updateError || tiersResp?.error)} incomplete={!original.length && !distanceTrial(update)} />
      {update && icao === 'CYYZ' && end > start && <ScopeComparison rows={comparisons}
        update={update} selected={edited || retired ? null : form.tier} choose={chooseTier} />}
      <p className="small muted">{t('ge.timeHint', { z: f.mode === 'utc' ? 'UTC' : t('ge.localTime') })}</p>
      <AarByHour start={start} end={end} rate={form.rate} byHour={form.byHour} onChange={byHour => set({ byHour })} z={z} />
      <Disclosure summary={t('gdp.pu.levels')}>
        <div className="gdp-hours">
          <label className="gdp-f sm">
            <span>{t('gdp.udp.mult')}</span>
            <input type="number" min={0} max={5} step={0.1} inputMode="decimal" data-udp-mult value={targetMult} onChange={e => { const n = Number(e.target.value); if (n >= 0 && n <= 5) set({ targetMult: n }); }} />
          </label>
          <label className="gdp-f sm">
            <span>{t('gdp.udp.limit')}</span>
            <input type="number" min={15} max={720} step={5} inputMode="numeric" data-udp-limit value={delayLimit} onChange={e => { const n = Number(e.target.value); if (n >= 15 && n <= 720) set({ delayLimit: n }); }} />
          </label>
        </div>
        <p className="small muted">{t('gdp.udp.help')}</p>
        <div className="gdp-hours">
          <span className="small" data-pu-for>{t(ownLv ? 'gdp.pu.levelsOwn' : 'gdp.pu.levelsGeneral', { a: icao })}</span>
          {(['low', 'medium', 'high'] as const).map(k => (
            <label key={k} className="gdp-f sm">
              <span>{t(`gdp.pu.${k}`)} (%)</span>
              <input type="number" min={0} max={100} inputMode="numeric" data-pu-level={k} value={lv[k]} onChange={e => { const n = Number(e.target.value); if (n >= 0 && n <= 100) patch({ popupPctBy: { ...(prefs.popupPctBy ?? {}), [icao]: { ...lv, [k]: n } } }); }} />
            </label>
          ))}
          {ownLv && <button className="btn btn-sm btn-quiet" data-pu-reset onClick={() => patch({ popupPctBy: Object.fromEntries(Object.entries(prefs.popupPctBy ?? {}).filter(([k]) => k !== icao)) })}>{t('gdp.pu.resetOwn', { l: prefs.popupPct.low, m: prefs.popupPct.medium, h: prefs.popupPct.high })}</button>}
        </div>
        <p className="small muted">{t('gdp.pu.help')}</p>
        <p className="small muted">{t('gdp.after.help')}</p>
      </Disclosure>
      {!r && !missing && <p className="note warn">{t(progHours.every(h => rateAt(h) > 0) ? 'gdp.needScope' : 'gdp.needRate')}</p>}
      {r && (
        <div className="d-body">
          <div className="d-chartbox">
            <DemandChart list={list} series={series} frame={[start, end]} now={now} tz={tz} onPick={setPicked} picked={picked} own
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
            {adv && (adv.avg != null || adv.max != null) && (
              <div className="gdp-vs" data-gdp-vs>
                <b>{t('gdp.vs.title', { n: adv.number ?? '—', k: adv.proposed ? t('gdp.adv.proposed') : t('gdp.adv.issued'), t: adv.adl ? z(Date.parse(adv.adl)) : '—', m: adv.mode ?? '—' })}</b>
                <table className="xwtab"><thead><tr><th /><th className="num">FSM</th><th className="num">Vigie</th><th className="num">Δ</th></tr></thead>
                  <tbody>
                    {([['fsmFlts', 'gdp.vs.flts', r.inWindow], ['fsmAffected', 'gdp.vs.affected', r.controlled], ['fsmTotal', 'gdp.vs.total', r.totalDelay]] as const).map(([k, label, mine]) => (
                      <tr key={k}><td>{t(label)}</td>
                        <td className="num"><input className="gdp-vs-in" type="number" min={0} inputMode="numeric" data-vs-in={k} aria-label={`FSM — ${t(label)}`} placeholder="—" value={adv[k] ?? ''}
                          onChange={e => { const n = e.target.value === '' ? null : Number(e.target.value); if (n == null || (Number.isFinite(n) && n >= 0)) set({ adv: { ...adv, [k]: n } }); }} /></td>
                        <td className="num">{mine}</td><td className="num">{adv[k] != null ? signed(mine - adv[k]!) : '—'}</td></tr>
                    ))}
                    {adv.avg != null && <tr><td>{t('gdp.avg')}</td><td className="num">{adv.avg}</td><td className="num">{r.avgDelay != null ? Math.round(r.avgDelay) : '—'}</td><td className="num">{r.avgDelay != null ? signed(Math.round(r.avgDelay) - adv.avg) : '—'}</td></tr>}
                    {adv.max != null && <tr><td>{t('gdp.max')}</td><td className="num">{adv.max}</td><td className="num">{r.maxDelay}{r.maxAcid ? <small className="muted"> {r.maxAcid}</small> : null}</td><td className="num">{signed(r.maxDelay - adv.max)}</td></tr>}
                  </tbody>
                </table>
                <p className="small muted">{t('gdp.vs.note')}</p>
                {(adv.start !== form.start || adv.end !== form.end) && <p className="small muted">{t('gdp.vs.changed')}</p>}
                {adv.avg != null && (() => {
                  // calibrate this airport's pop-up level so the modelled average matches FSM's (1.47) — only on data
                  // from before control: once AADC shows the program's CTAs without an earlier ETA, the fit is meaningless
                  const k = level === 'low' || level === 'high' ? level : 'medium';
                  const blocked = r.ctaNoPre > 0;
                  const go = () => {
                    const c = calibratePopups(d, params, adv.avg!);
                    if (!c) { setCalMsg(t('gdp.cal.none')); return; }
                    patch({ popupPctBy: { ...(prefs.popupPctBy ?? {}), [icao]: { ...lv, [k]: c.pct } }, gdpForm: { ...prefs.gdpForm, [icao]: { ...form, popupLevel: k } } });
                    setCalMsg(t('gdp.cal.done', { l: t(`gdp.pu.${k}`), a: icao, p: c.pct, v: Math.round(c.avg ?? 0), f: adv.avg!, m: c.max }));
                  };
                  return (
                    <p className="small" data-gdp-cal>
                      <button className="btn btn-sm" data-gdp-cal-btn disabled={blocked} onClick={go}>{t('gdp.cal.btn', { l: t(`gdp.pu.${k}`), a: icao })}</button>
                      {blocked ? <span className="src-warn" data-gdp-cal-blocked> {t('gdp.cal.blocked', { n: r.ctaNoPre })}</span> : calMsg && <span data-gdp-cal-msg> {calMsg}</span>}
                    </p>
                  );
                })()}
              </div>
            )}
            <ul className="d-points">
              {r.individual.length > 0 && <li>{t('sc.count', { n: r.individual.length })}</li>}
              <li>{t('gdp.exempt', { a: r.exempt.airborne, s: r.exempt.scope, l: r.exempt.arrived })}</li>
              {r.avgAll != null && <li className="muted">{t('gdp.avgAll', { n: r.inWindow, a: Math.round(r.avgAll) })}</li>}
              <li data-gdp-order>{r.byLog > 0 ? t('gdp.order.log', { n: r.byLog, m: r.byEta }) : t('gdp.order.eta')}</li>
              {r.timedOut > 0 && <li>{t('gdp.timedOut', { n: r.timedOut })}</li>}
              {asOf != null && <li data-gdp-asof>{t('gdp.asOfNote', { t: z(asOf), n: r.rebuilt })}</li>}
              {r.popups.length > 0 && <li>{t('gdp.udp.popupDelay', { d: popupDelayText(r, z), l: delayLimit })}</li>}
              {r.vsFsm && <li data-gdp-vsfsm>{t('gdp.vsFsm', { n: r.vsFsm.n, w5: r.vsFsm.within5, w15: r.vsFsm.within15, m: Math.round(r.vsFsm.meanAbs) })}</li>}
              {r.spill > 0 ? <li className="warn">{t('gdp.spill', { n: r.spill, e: zEnd(end), x: r.lastSlot != null ? z(r.lastSlot) : '—' })}</li> : <li>{t('gdp.noSpill', { e: zEnd(end) })}</li>}
              {r.byCenter.length > 0 && <li>{t('gdp.topCenters')}: {r.byCenter.slice(0, 5).map(g => `${g.name} ${g.controlled} (${Math.round(g.avg)} min)`).join(' · ')}</li>}
              {r.warnings.filter(w => w.code !== 'spill').map(w => (
                <li key={w.code} className={['existing', 'statusDiff', 'beyondData', 'unplaced', 'unknownCodes', 'asOfBeforeData', 'ctaNoPre', 'backlog'].includes(w.code) ? 'warn' : 'muted'}>
                  {t(`gdp.w.${w.code}`, { n: w.n ?? 0, x: w.code === 'beyondData' && w.x ? zEnd(Date.parse(w.x) + 60_000) : w.code === 'asOfBeforeData' && w.x ? z(Date.parse(w.x)) : w.x ?? '' })}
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
          <Disclosure summary={<>{t('gdp.binTable')}</>}>
            <div className="scroll">
              <table className="xwtab d-htab" data-gdp-bins>
                <thead><tr><th>{t('gdp.binCol')}</th><th className="num">{t('gdp.controlledCol')}</th><th className="num">{t('gdp.avgCol')}</th></tr></thead>
                <tbody>{r.bins.map(b => <tr key={b.start}><td className="mono">{z(b.start)}</td><td className="num">{b.n || ''}</td><td className="num">{b.avg != null ? Math.round(b.avg) : ''}</td></tr>)}</tbody>
              </table>
            </div>
            <p className="small muted">{t('gdp.binHelp')}</p>
          </Disclosure>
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
                <thead><tr><th>{t('dc.flight')}</th><th>{t('dc.origin')}</th><th>{t('gdp.center')}</th><th>ETD</th><th>{t('gdp.edct')}</th><th>ETA</th><th>{t('gdp.slot')}</th>{hasCta && <th>{t('gdp.fsmCta')}</th>}<th className="num">{t('gdp.delay')}</th></tr></thead>
                <tbody>
                  {shown.map((x, i) => (
                    <tr key={x.acid + i}>
                      <td className="mono"><b>{x.acid}</b> <span className="muted">{x.type}</span></td><td className="mono">{x.origin}</td><td className="mono">{x.center}</td>
                      <td className="mono">{x.etdRaw}</td><td className="mono">{x.edct != null ? z(x.edct) : '—'}</td>
                      <td className="mono">{z(x.erta)}{x.timedOut && <span className="tag" title={t('gdp.toTitle')}>TO</span>}{x.orderSrc === 'log' && x.order < x.erta - 60_000 && <span className="tag" title={t('gdp.orderTitle', { t: z(x.order) })}>S</span>}</td>
                      <td className="mono">{x.slot != null ? z(x.slot) : '—'}</td>{hasCta && <td className="mono">{x.cta != null ? z(x.cta) : '—'}</td>}<td className="num"><b>{x.delay}</b></td>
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
