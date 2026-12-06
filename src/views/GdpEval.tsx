// GDP evaluation (formerly the separate GDP evaluator): impact of a program in effect, hour by hour.
// Program delays come from Vigie's own AADC ETA log (CTA − ETA seen before control) or from an FSM flight table
// (pasted, or read from a photo on the server). Scope tiers are the ATFM Policy Manual's, served by /api/tiers.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DemandAirport } from '../../shared/aadc';
import { flightsFromLog } from '../../shared/etaLog';
import { parseScope } from '../../shared/gdp';
import { aarCapacity, aarText, COL_KEYS, detectColumns, evaluate, flightsFromTable, hourlyLog, parseTable, periodRates, reportText, smallestTier, toCsv, type ColKey, type EvalFlight, type PeriodBy } from '../../shared/gdpEval';
import { loadEtaLog, useEtaLogs } from '../etaStore';
import { demoEtaLog } from '../fixtures';
import { useT } from '../i18n';
import { usePersist, type GdpEvalForm } from '../store';
import { Disclosure, Icon, Seg, useFmt } from '../ui';
import { AarInput, programHours } from './AarByHour';
import { useTiers } from './GdpModel';
import { TimeField } from './TimeField';

const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** AAR of the evaluated period: one field for the whole period (when it spans several clock hours) and one per hour.
 *  Hours without their own AAR take the program rate; keys are the clock hours (ISO), shared with the hourly tables. */
function PeriodAar({ from, to, rate, byHour, onChange, z }: {
  from: number; to: number; rate: number; byHour: Record<string, number>;
  onChange: (byHour: Record<string, number>) => void; z: (ms: number) => string;
}) {
  const t = useT();
  const hours = programHours(from, to);
  if (!hours.length) return null;
  const at = (h: number) => byHour[iso(h)] ?? rate;
  const vals = hours.map(at);
  const same = vals.every(v => v === vals[0]);
  const changed = hours.filter(h => at(h) !== rate).length;
  const setHours = (hs: number[], n: number) => {
    const next = { ...byHour };
    for (const h of hs) { if (n > 0 && n !== rate) next[iso(h)] = n; else delete next[iso(h)]; }
    onChange(next);
  };
  return (
    <div className="gde-aar" data-ge-aar>
      <div className="gde-aar-h">
        <span className="small"><b>{t('ge.periodAar', { a: z(from), b: z(to - 60_000) })}</b> · {t('ge.periodAarHint', { r: rate })}</span>
        {changed > 0 && <button className="btn btn-sm btn-quiet" onClick={() => setHours(hours, rate)}>{t('ge.aarBack', { r: rate })}</button>}
      </div>
      <div className="gdp-hours">
        {hours.length > 1 && (
          <label className="gdp-f sm gde-whole">
            <span>{t('ge.wholePeriod')}</span>
            <AarInput id="whole" value={same ? vals[0] : null} placeholder="—" label={t('ge.wholeAar')} onChange={n => setHours(hours, n)} />
          </label>
        )}
        {hours.map(h => {
          const label = z(Math.max(h, from));
          return (
            <label key={h} className={`gdp-f sm${at(h) !== rate ? ' changed' : ''}`}>
              <span>{label}</span>
              <AarInput value={at(h)} label={t('ge.aarAt', { h: label })} onChange={n => setHours([h], n)} />
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** Resize a photo to JPEG (max 2000 px) in the browser; Safari also converts HEIC this way. */
async function toJpeg(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('this image format cannot be read here — use JPEG or PNG')); i.src = url; });
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88);
  } finally { URL.revokeObjectURL(url); }
}

export function GdpEval({ icao, d, tz, now }: { icao: string; d: DemandAirport; tz: string; now: number }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const demo = prefs.demo;
  const tiersResp = useTiers();
  const tiers = tiersResp?.tiers?.[icao] ?? [];
  useEffect(() => { if (!demo) loadEtaLog(icao); }, [icao, demo]);
  const liveLog = useEtaLogs(s => s.logs[icao]);
  const logSince = useEtaLogs(s => s.since[icao]);
  const log = useMemo(() => (demo ? demoEtaLog(d, now) : liveLog ?? {}), [demo, d, liveLog, demo ? Math.floor(now / 600_000) : 0]);
  const logFlights = useMemo(() => flightsFromLog(log), [log]);

  // ---------------------------------------------------------------- form (defaults from what is known)
  const model = prefs.gdpForm[icao];
  const stored = prefs.gdpEval[icao];
  const defaults = (): GdpEvalForm => {
    const ctas = logFlights.filter(x => x.controlled && x.cta != null).map(x => x.cta!);
    const tier = tiers[0] ?? null;
    let start: number, end: number, rate: number;
    let tierName: string | null = tier?.name ?? null, scopeText: string = tier?.scope ?? "";
    if (model) { start = Date.parse(model.start); end = Date.parse(model.end); rate = model.rate; tierName = model.tier; scopeText = model.scopeText || scopeText; }
    else if (ctas.length) { start = Math.floor(Math.min(...ctas) / H) * H; end = Math.ceil((Math.max(...ctas) + 1) / H) * H; rate = d.defaultAar ?? 30; }
    else { start = Math.floor(now / H) * H; end = start + 4 * H; rate = d.defaultAar ?? 30; }
    return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), rate, byHour: model?.byHour ?? {}, tier: tierName, scopeText, source: 'aadc', fsmText: '', hasHeader: true, mapping: null, period: 'prev', from: new Date(start).toISOString(), to: new Date(start + H).toISOString(), by: 'cta', emptyAsZero: false, overrides: {} };
  };
  const form: GdpEvalForm = stored ?? defaults();
  const set = (p: Partial<GdpEvalForm>) => patch({ gdpEval: { ...prefs.gdpEval, [icao]: { ...form, ...p } } });
  // any minute (typed); the end is exclusive
  const start = Date.parse(form.start), end = Math.max(start + 60_000, Date.parse(form.end));
  const tierScope = tiers.find(x => x.name === form.tier)?.scope ?? null;
  const scopeText = form.tier && !stored ? tierScope ?? form.scopeText : form.scopeText;
  const edited = tierScope != null && scopeText.trim().replace(/\s+/g, ' ') !== tierScope.trim().replace(/\s+/g, ' ');
  const scope = useMemo(() => parseScope(scopeText), [scopeText]);

  // ---------------------------------------------------------------- FSM table
  const table = useMemo(() => parseTable(form.fsmText, form.hasHeader), [form.fsmText, form.hasHeader]);
  const cols: ColKey[] = form.mapping && form.mapping.length === table.headers.length ? (form.mapping as ColKey[]) : detectColumns(table.headers);
  const fsmFlights = useMemo(() => flightsFromTable(table, cols, start), [table, cols.join(','), start]);
  const fsm = form.source === 'fsm';
  const flights: EvalFlight[] = fsm ? fsmFlights : logFlights;
  const hasCenter = fsm ? cols.includes('center') : true;
  // an FSM list without the chosen time column: CTA, else ETA (an arrivals list has the actual arrival time), else all rows
  const by: PeriodBy = fsm && !cols.includes(form.by as ColKey) && form.by !== 'all' ? (cols.includes('cta') ? 'cta' : cols.includes('eta') ? 'eta' : 'all') : form.by;

  // ---------------------------------------------------------------- period
  const nowH = Math.floor(now / H) * H;
  const cFrom = Date.parse(form.from), cTo = Date.parse(form.to);
  const [from, to] = form.period === 'prev' ? [nowH - H, nowH] : form.period === 'since' ? [start, Math.max(Math.min(start + H, end), Math.min(now, end))] : [cFrom, cTo > cFrom ? cTo : cFrom + H];
  const setPeriod = (a: number, b: number) => set({ period: 'custom', from: iso(a), to: iso(b > a ? b : a + H) });
  // the hour strip: tap an hour to evaluate it; the hour just before or after extends the period, an end hour shrinks it
  const fromH = Math.floor(from / H) * H, toH = Math.ceil(to / H) * H;
  const tapHour = (h: number) => {
    const clipA = Math.max(h, start), clipB = Math.min(h + H, end);
    if (h === toH) setPeriod(from, clipB);
    else if (h + H === fromH) setPeriod(clipA, to);
    else if (toH - fromH > H && h === fromH) setPeriod(h + H, to);
    else if (toH - fromH > H && h + H === toH) setPeriod(from, h);
    else setPeriod(clipA, clipB > clipA ? clipB : h + H);
  };
  const params = { scope, from, to, by, emptyAsZero: form.emptyAsZero, overrides: form.overrides, hasCenter };
  const r = useMemo(() => evaluate(flights, params), [flights, scopeText, from, to, by, form.emptyAsZero, form.overrides, hasCenter]);
  const hourly = useMemo(() => hourlyLog(flights, { scope, by, emptyAsZero: form.emptyAsZero, overrides: form.overrides, hasCenter }, start, Math.min(Math.max(now, start + H), end)), [flights, scopeText, by, form.emptyAsZero, form.overrides, start, end, Math.floor(now / 60_000)]);
  const rateAt = (h: number) => form.byHour[new Date(h).toISOString()] ?? form.rate;
  const arrivals = useMemo(() => {
    const out: Array<{ h: number; rate: number; planned: number; landed: number }> = [];
    for (let h = Math.floor(start / H) * H; h < end; h += H) {
      const inH = (x: number | null) => x != null && x >= h && x < h + H;
      out.push({ h, rate: rateAt(h), planned: logFlights.filter(x => inH(x.controlled ? x.cta : x.eta)).length, landed: logFlights.filter(x => x.arrived && inH(x.eta)).length });
    }
    return out;
  }, [logFlights, start, end, form.rate, form.byHour]);

  // ---------------------------------------------------------------- formatting, report
  const z = (ms: number | null) => (ms == null ? '—' : f.time(new Date(ms).toISOString(), tz));
  const zEnd = (ms: number) => z(ms - 60_000);
  const runs = periodRates(from, to, form.rate, form.byHour);
  const rates = runs.map(x => x.rate);
  const aarShort = rates.length ? (Math.min(...rates) === Math.max(...rates) ? String(rates[0]) : `${Math.min(...rates)}–${Math.max(...rates)}`) : '—';
  const tierLabel = form.tier ? `${form.tier}${edited ? ` (${t('gdp.edited')})` : ''}` : t('gdp.custom');
  const sourceLabel = fsm ? t('ge.src.fsm') : demo ? `${t('ge.src.aadc')} — ${t('trk.demo')}` : t('ge.src.aadc');
  const report = reportText({ icao, tier: tierLabel, scopeText, start, end, from, to, by, source: sourceLabel, r, fmt: ms => z(ms), levelName: n => t(`gdp.lvl.${n}`), aar: aarText(runs, ms => z(ms)) });
  const [reportEdit, setReportEdit] = useState<string | null>(null);
  useEffect(() => setReportEdit(null), [report]);
  const [copied, setCopied] = useState(false);
  const [sortBy, setSortBy] = useState<'time' | 'delay'>('time');
  const tierOf = (x: { center: string; origin: string }) => smallestTier(x, tiers);
  const downloadCsv = () => {
    const blob = new Blob([toCsv(r, tierOf, ms => (ms == null ? '' : new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z'))], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${icao}-gdp-evaluation-${new Date(from).toISOString().slice(0, 13).replace(/[-T]/g, '')}Z.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------------------------------------------------------------- photo import
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrMsg, setOcrMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const readPhoto = async (file: Blob) => {
    setOcrBusy(true); setOcrMsg(null);
    try {
      const image = await toJpeg(file);
      const res = await fetch('/api/ocr', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image, mediaType: 'image/jpeg' }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { setOcrMsg(j.configured === false ? t('ge.ocrNotSet') : j.error ?? `HTTP ${res.status}`); return; }
      const text = String(j.text ?? '').trim();
      if (!text) { setOcrMsg(t('ge.ocrEmpty')); return; }
      // a second photo appends its rows (its header line is dropped when it matches)
      const add = form.fsmText.trim() ? text.split('\n').filter((l, i) => !(i === 0 && form.hasHeader && detectColumns(parseTable(l).headers).some(k => k !== 'ignore'))).join('\n') : text;
      set({ fsmText: form.fsmText.trim() ? `${form.fsmText.trim()}\n${add}` : add, source: 'fsm', mapping: null });
      setOcrMsg(j.complete === false ? t('ge.ocrPartial') : t('ge.ocrDone', { n: add.split('\n').length - (form.fsmText.trim() ? 0 : 1) }));
    } catch (e) { setOcrMsg(e instanceof Error ? e.message : String(e)); }
    finally { setOcrBusy(false); }
  };

  const counted = r.rows.filter(x => x.counted);
  return (
    <div className="gdp gde">
      {/* 1. program */}
      <section className="gde-step">
        <h3><span className="gde-n">1</span>{t('ge.program')}</h3>
        <div className="gdp-form">
          <TimeField id="start" label={t('gdp.start')} value={start} tz={tz} now={now} onChange={s => set({ start: iso(s), end: iso(end > s ? end : s + H) })} />
          <TimeField id="end" label={t('ge.endUntil')} value={end} tz={tz} now={now} end min={start} onChange={e => set({ end: iso(e) })} />
          <label className="gdp-f"><span>{t('gdp.rate')}</span>
            <input type="number" min={1} max={120} inputMode="numeric" value={form.rate} onChange={e => { const n = Number(e.target.value); if (n > 0) set({ rate: n }); }} />
          </label>
          <label className="gdp-f"><span>{t('gdp.tier')}</span>
            <select value={form.tier ?? ''} onChange={e => { const name = e.target.value || null; const tr = tiers.find(x => x.name === name); set({ tier: name, scopeText: tr?.scope ?? scopeText }); }}>
              {tiers.map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
              <option value="">{t('gdp.custom')}</option>
            </select>
          </label>
          {model && <button className="btn btn-sm" onClick={() => set({ start: model.start, end: model.end, rate: model.rate, byHour: model.byHour, tier: model.tier, scopeText: model.scopeText })}>{t('ge.useModel')}</button>}
          <button className="btn btn-sm btn-quiet" onClick={() => patch({ gdpEval: Object.fromEntries(Object.entries(prefs.gdpEval).filter(([k]) => k !== icao)) })}>{t('gdp.resetForm')}</button>
        </div>
        <div className="gdp-scope">
          <label>
            <span className="small">{t('gdp.facilities')}{edited && <span className="tag tag-warn">{t('gdp.edited')}</span>}</span>
            <textarea rows={2} value={scopeText} onChange={e => set({ scopeText: e.target.value })} spellCheck={false} aria-label={t('gdp.facilities')} />
          </label>
          {edited && <button className="btn btn-sm" onClick={() => set({ scopeText: tierScope! })}>{t('gdp.resetTier')}</button>}
          <p className="small muted">{tiersResp == null ? t('loading') : tiersResp.configured ? t('gdp.tiersSource') : t('gdp.tiersMissing')}</p>
        </div>
        <p className="small muted">{t('ge.timeHint', { z: f.mode === 'utc' ? 'UTC' : t('ge.localTime') })}</p>
      </section>

      {/* 2. period */}
      <section className="gde-step">
        <h3><span className="gde-n">2</span>{t('ge.period')}</h3>
        <div className="d-controls">
          <Seg label={t('ge.period')} small value={form.period} onChange={x => set({ period: x })} options={[
            { v: 'prev', label: t('ge.prev', { a: z(nowH - H), b: zEnd(nowH) }) },
            { v: 'since', label: t('ge.since') },
            { v: 'custom', label: t('dc.custom') },
          ]} />
          <Seg label={t('ge.by')} small value={by} onChange={x => set({ by: x })} options={(['cta', 'eta', 'ctd', 'etd', 'all'] as PeriodBy[]).filter(k => k === 'all' || !fsm || cols.includes(k as ColKey) || (!fsm && (k === 'cta' || k === 'eta'))).filter(k => fsm || k === 'cta' || k === 'eta' || k === 'all').map(k => ({ v: k, label: k === 'all' ? t('ge.allRows') : k === 'ctd' ? 'CTD/EDCT' : k.toUpperCase() }))} />
        </div>
        <div className="gdp-form gde-period">
          <TimeField id="from" label={t('ge.from')} value={from} tz={tz} now={now} onChange={a => setPeriod(a, to)} />
          <TimeField id="to" label={t('ge.toUntil')} value={to} tz={tz} now={now} end min={from} onChange={b => setPeriod(from, b)} />
        </div>
        <div className="gde-timeline" aria-hidden="true">
          {programHours(start, end).map(h => (
            <button key={h} tabIndex={-1} className={`gde-h${h < to && h + H > from ? ' on' : ''}${h <= now && now < h + H ? ' now' : ''}${rateAt(h) !== form.rate ? ' chg' : ''}`} onClick={() => tapHour(h)}>
              <span>{z(Math.max(h, start))}</span><small>{rateAt(h)}</small>
            </button>
          ))}
        </div>
        <p className="small muted">{t('ge.periodIs', { a: z(from), b: zEnd(to), by: by === 'all' ? t('ge.allRows') : by.toUpperCase() })}</p>
        <PeriodAar from={from} to={to} rate={form.rate} byHour={form.byHour} onChange={x => set({ byHour: x })} z={ms => z(ms)} />
      </section>

      {/* 3. flights */}
      <section className="gde-step">
        <h3><span className="gde-n">3</span>{t('ge.flights')}</h3>
        <Seg label={t('ge.source')} small value={form.source} onChange={x => set({ source: x })} options={[{ v: 'aadc', label: t('ge.src.aadc') }, { v: 'fsm', label: t('ge.src.fsm') }]} />
        {!fsm && (
          <p className="small muted">
            {demo ? t('ge.aadcDemo') : t('ge.aadcHow', { n: Object.keys(log).length, s: logSince ? f.timeDay(new Date(logSince).toISOString(), tz, new Date(now).toISOString()) : '—' })}
          </p>
        )}
        {fsm && (
          <div className="gde-fsm">
            <div className="row-gap">
              <button className="btn btn-sm" disabled={ocrBusy} onClick={() => fileRef.current?.click()}><Icon.plus />{t('ge.readPhoto')}</button>
              <button className="btn btn-sm" disabled={ocrBusy} onClick={() => camRef.current?.click()}>{t('ge.takePhoto')}</button>
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={async e => { for (const file of Array.from(e.target.files ?? [])) await readPhoto(file); e.target.value = ''; }} />
              <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={async e => { const file = e.target.files?.[0]; if (file) await readPhoto(file); e.target.value = ''; }} />
              {ocrBusy && <span className="small muted">{t('ge.reading')}</span>}
              {form.fsmText && <button className="btn btn-sm btn-quiet" onClick={() => set({ fsmText: '', mapping: null, overrides: {} })}>{t('ge.clear')}</button>}
            </div>
            {ocrMsg && <p className="note small">{ocrMsg}</p>}
            <textarea className="gde-paste" rows={form.fsmText ? 6 : 4} value={form.fsmText} placeholder={t('ge.pastePh')} spellCheck={false} aria-label={t('ge.pasteLabel')}
              onChange={e => set({ fsmText: e.target.value, mapping: null })}
              onPaste={async e => { const img = Array.from(e.clipboardData.items).find(i => i.type.startsWith('image/')); if (img) { e.preventDefault(); const file = img.getAsFile(); if (file) await readPhoto(file); } }} />
            <label className="small gde-chk"><input type="checkbox" checked={form.hasHeader} onChange={e => set({ hasHeader: e.target.checked, mapping: null })} /> {t('ge.firstHeaders')}</label>
            {table.headers.length > 0 && (
              <div className="scroll">
                <table className="xwtab gde-map">
                  <thead>
                    <tr>{table.headers.map((h, i) => <th key={i} className={`c-${cols[i]}`}>{h}</th>)}</tr>
                    <tr>{table.headers.map((_, i) => (
                      <th key={i}><select aria-label={t('ge.colMeaning', { c: table.headers[i] })} value={cols[i]} onChange={e => { const next = [...cols]; const v = e.target.value as ColKey; if (v !== 'ignore') next.forEach((k, j) => { if (k === v && j !== i) next[j] = 'ignore'; }); next[i] = v; set({ mapping: next }); }}>
                        {COL_KEYS.map(k => <option key={k} value={k}>{t(`ge.col.${k}`)}</option>)}
                      </select></th>
                    ))}</tr>
                  </thead>
                  <tbody>{table.rows.slice(0, 4).map((row, ri) => <tr key={ri}>{row.map((c, ci) => <td key={ci} className={`mono c-${cols[ci]}`}>{c}</td>)}</tr>)}</tbody>
                </table>
                {table.rows.length > 4 && <p className="small muted">{t('ge.moreRows', { n: table.rows.length - 4 })}</p>}
              </div>
            )}
            {table.rows.length > 0 && !cols.includes('center') && <p className="note warn small">{t('ge.noCenter')}</p>}
            {table.rows.length > 0 && !cols.includes('delay') && <p className="note warn small">{t('ge.noDelay')}</p>}
          </div>
        )}
        <label className="small gde-chk"><input type="checkbox" checked={form.emptyAsZero} onChange={e => set({ emptyAsZero: e.target.checked })} /> {t('ge.emptyAsZero')}</label>
      </section>

      {/* 4. results */}
      <section className="gde-step gde-res" aria-label={t('gdp.results')}>
        <h3><span className="gde-n">4</span>{t('ge.results', { a: z(from), b: zEnd(to) })}</h3>
        <div className={`gde-banner imp-${r.impact?.tone ?? 'ok'}`}>
          <span className="eyebrow">{t('ge.impact')}</span>
          <b>{r.impact ? t(`gdp.lvl.${r.impact.name}`) : '—'}</b>
          <span>{r.avg != null ? t('ge.avgLine', { a: Math.round(r.avg), n: r.counted, t: r.total }) : t('ge.nothing')}</span>
        </div>
        <div className="d-kpis gde-kpis">
          <div className="d-kpi"><span className="eyebrow">{t('ge.counted')}</span><b>{r.counted}</b><small>{t('ge.ofInScope', { n: r.inScope })}</small></div>
          <div className="d-kpi"><span className="eyebrow">{t('gdp.total')}</span><b>{r.total}</b><small>min</small></div>
          <div className="d-kpi"><span className="eyebrow">{t('gdp.avg')}</span><b>{r.avg != null ? Math.round(r.avg) : '—'}</b><small>{r.avg != null ? `${r.avg.toFixed(1)} min` : ''}</small></div>
          <div className="d-kpi"><span className="eyebrow">{t('ge.outScope')}</span><b>{r.outOfScope}</b><small>{t('ge.inPeriod', { n: r.inPeriod })}</small></div>
          <div className="d-kpi" data-ge-kpi="aar"><span className="eyebrow">AAR</span><b>{aarShort}</b><small>{t('ge.aarCap', { n: aarCapacity(runs) })}</small></div>
        </div>
        <ul className="d-points">
          {r.missingDelay > 0 && <li className="warn">{fsm ? t('ge.missingFsm', { n: r.missingDelay }) : t('ge.missingAadc', { n: r.missingDelay })}</li>}
          {r.emptyCenter > 0 && <li className="warn">{t('ge.emptyCenter', { n: r.emptyCenter })}</li>}
          {!hasCenter && <li className="warn">{t('ge.noCenter')}</li>}
          {r.cancelled > 0 && <li>{t('ge.cancelled', { n: r.cancelled })}</li>}
          {r.unseen > 0 && <li className="warn" data-ge-unseen>{t('ge.unseen', { n: r.unseen })}</li>}
          {r.exempt > 0 && <li>{t('ge.exempt', { n: r.exempt })}</li>}
          {r.noTime > 0 && by !== 'all' && <li className="muted">{t('ge.noTime', { n: r.noTime, by: by.toUpperCase() })}</li>}
          {!fsm && <li className="muted">{t('ge.aadcNote')}</li>}
        </ul>
        {(() => {
          // what FSM anticipated for the whole program, from the advisory pasted in the GDP model (1.47)
          const a = model?.adv;
          if (!a || (a.avg == null && a.max == null)) return null;
          return <p className="small gde-adv" data-ge-adv>{t('ge.advRef', { n: a.number ?? '—', k: a.proposed ? t('gdp.adv.proposed') : t('gdp.adv.issued'), a: a.avg ?? '—', m: a.max ?? '—', va: r.avg != null ? Math.round(r.avg) : '—', vm: r.max ?? '—' })}</p>;
        })()}
        <div className="gde-sort">
          <Seg label={t('ge.sort')} small value={sortBy} onChange={setSortBy} options={[{ v: 'time', label: t('ge.sort.time') }, { v: 'delay', label: t('ge.sort.delay') }]} />
        </div>
        <div className="scroll">
          <table className="xwtab gde-tab">
            <thead><tr><th>{by === 'all' ? 'CTA/ETA' : by.toUpperCase()}</th><th>{t('dc.flight')}</th><th>{t('dc.origin')}</th><th>DCENTR</th><th>{t('ge.smallestTier')}</th><th className="num">{t('ge.pgmDelay')}</th><th>{t('ge.inScope')}</th></tr></thead>
            <tbody>
              {(sortBy === 'delay' ? [...r.rows].sort((a, b) => Number(b.counted) - Number(a.counted) || (b.delay ?? -1) - (a.delay ?? -1) || (a.at ?? 0) - (b.at ?? 0)) : r.rows).map(x => (
                <tr key={x.id} className={`${x.inScope ? 'in' : ''}${x.manual ? ' manual' : ''}${x.cancelled ? ' cnx' : ''}`}>
                  <td className="mono">{z(x.at)}</td>
                  <td className="mono"><b>{x.acid}</b>{x.aka?.length ? <small className="muted" data-aka> {t('ge.aka', { list: x.aka.join(', ') })}</small> : null}{x.cancelled && <span className="tag">CNX</span>}{x.exempt && <span className="tag">{t('ge.exemptTag')}</span>}{x.unseen && <span className="tag tag-warn" data-unseen>{t('ge.unseenTag')}</span>}</td>
                  <td className="mono">{x.origin}</td>
                  <td className={`mono${x.emptyCenter ? ' bad' : ''}`}>{x.center || '—'}</td>
                  <td className="mono small">{tierOf(x) ?? '—'}</td>
                  <td className={`num${x.inScope && x.delay == null && !x.exempt && !x.unseen ? ' bad' : ''}`}>{x.delay ?? (x.unmeasured ? t('ge.notMeasured') : '—')}</td>
                  <td><label className="gde-in"><input type="checkbox" checked={x.inScope} onChange={e => { const ov = { ...form.overrides }; if (e.target.checked === x.auto) delete ov[x.id]; else ov[x.id] = e.target.checked; set({ overrides: ov }); }} aria-label={t('ge.inScopeFor', { a: x.acid })} />{x.manual && <span className="tag tag-warn">{t('ge.manual')}</span>}</label></td>
                </tr>
              ))}
              {!r.rows.length && <tr><td colSpan={7} className="muted">{t('ge.noRows')}</td></tr>}
            </tbody>
            {counted.length > 0 && <tfoot><tr><td colSpan={5}>{t('ge.footer', { n: counted.length })}</td><td className="num"><b>{r.total}</b></td><td>{t('ge.avgShort', { a: r.avg != null ? Math.round(r.avg) : '—' })}</td></tr></tfoot>}
          </table>
        </div>
        {/* recap of the period under the list (1.46.5) */}
        {r.rows.length > 0 && (
          <dl className="gde-recap" data-ge-recap aria-label={t('ge.recap')}>
            <div><dt>{t('ge.rc.arr')}</dt><dd>{r.inPeriod}</dd></div>
            <div className="in"><dt>{t('ge.rc.scope')}</dt><dd>{r.inScope}{r.counted !== r.inScope && <small> · {t('ge.rc.counted', { n: r.counted })}</small>}</dd></div>
            <div><dt>{t('ge.rc.total')}</dt><dd>{r.total} min</dd></div>
            <div><dt>{t('ge.rc.avg')}</dt><dd>{r.avg != null ? `${r.avg.toFixed(1)} min` : '—'}</dd></div>
            <div><dt>{t('ge.rc.max')}</dt><dd>{r.max != null ? <>{r.max} min<small> · {r.maxAcid}</small></> : '—'}</dd></div>
            <div className={`rc-imp imp-${r.impact?.tone ?? 'ok'}`}><dt>{t('ge.impact')}</dt><dd>{r.impact ? t(`gdp.lvl.${r.impact.name}`) : '—'}</dd></div>
          </dl>
        )}
      </section>

      <Disclosure summary={<>{t('ge.hourlyLog')} ({hourly.length})</>} open>
        <div className="scroll">
          <table className="xwtab d-htab">
            <thead><tr><th>{t('dc.hour')}</th><th className="num">AAR</th><th className="num">{t('ge.inScope')}</th><th className="num">{t('ge.counted')}</th><th className="num">{t('gdp.totalCol')}</th><th className="num">{t('gdp.avgCol')}</th><th>{t('ge.impact')}</th><th>{t('ge.trend')}</th></tr></thead>
            <tbody>
              {hourly.map(h => (
                <tr key={h.start}>
                  <td className="mono">{z(Math.max(h.start, start))}–{zEnd(Math.min(h.start + H, end))}</td><td className={`num${rateAt(h.start) !== form.rate ? ' changed' : ''}`}>{rateAt(h.start)}</td><td className="num">{h.inScope}</td><td className="num">{h.counted}</td><td className="num">{h.total}</td>
                  <td className="num">{h.avg != null ? Math.round(h.avg) : '—'}</td>
                  <td>{h.impact ? <span className={`imp imp-${h.impact.tone}`}>{t(`gdp.lvl.${h.impact.name}`)}</span> : '—'}</td>
                  <td>{h.trend === 'up' ? '▲' : h.trend === 'down' ? '▼' : h.trend === 'flat' ? '▬' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Disclosure>
      <Disclosure summary={t('ge.vsRate')}>
        <div className="scroll">
          <table className="xwtab d-htab">
            <thead><tr><th>{t('dc.hour')}</th><th className="num">{t('ge.programmed')}</th><th className="num">{t('ge.planned')}</th><th className="num">{t('ge.landed')}</th><th className="num">Δ</th></tr></thead>
            <tbody>
              {arrivals.map(a => (
                <tr key={a.h} className={a.h + H <= now && a.landed > a.rate ? 'over' : ''}>
                  <td className="mono">{z(Math.max(a.h, start))}</td><td className={`num${a.rate !== form.rate ? ' changed' : ''}`}>{a.rate}</td><td className="num">{a.planned}</td>
                  <td className="num">{a.h <= now ? a.landed : '—'}</td>
                  <td className="num">{a.h + H <= now ? (a.landed - a.rate > 0 ? `+${a.landed - a.rate}` : a.landed - a.rate) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">{t('ge.vsRateNote')}</p>
      </Disclosure>
      <section className="gde-step">
        <h3>{t('ge.report')}</h3>
        <textarea className="gde-report mono" rows={6} value={reportEdit ?? report} onChange={e => setReportEdit(e.target.value)} aria-label={t('ge.report')} />
        <div className="row-gap">
          <button className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(reportEdit ?? report).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}><Icon.copy />{copied ? t('gdp.copied') : t('ge.copy')}</button>
          <button className="btn btn-sm" onClick={downloadCsv}>{t('ge.csv')}</button>
          <button className="btn btn-sm" onClick={() => window.print()}>{t('ge.print')}</button>
        </div>
      </section>
    </div>
  );
}
