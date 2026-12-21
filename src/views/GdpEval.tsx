// GDP evaluation (formerly the separate GDP evaluator): for a chosen period — the last hour, since the program
// start, or any period — the arrivals, the flights the program captured (within its scope, highlighted), their
// program delays, and the maths: total ÷ captured = average → impact (1.48). Since 1.53 the arrivals and their
// program delays come from the FSM list only (pasted, or read from a photo on the server), or a delay typed in the
// table: the FAA arrival list does not keep program delays, so it is not offered here. Scope tiers are the ATFM
// Policy Manual's (/api/tiers).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { aiFailure, aiHeaders, aiName, useAIProvider } from '../ai';
import type { DemandAirport } from '../../shared/aadc';
import { parseAdvisory, sameAirport } from '../../shared/advisory';
import { parseScope } from '../../shared/gdp';
import { aarCapacity, aarText, COL_KEYS, detectColumns, evaluate, flightsFromTable, hourlyLog, parseTable, periodRates, reportText, smallestTier, toCsv, type ColKey, type EvalFlight, type EvalRow, type PeriodBy } from '../../shared/gdpEval';
import { useT } from '../i18n';
import { usePersist, type GdpEvalForm } from '../store';
import { Disclosure, Icon, Seg, useFmt } from '../ui';
import { AarByHour, programHours } from './AarByHour';
import { useTiers } from './GdpModel';
import { activeUpdate, datedAdvisory, distanceTrial, flightRef, isTrialTier, formScope, publishedTiers } from '../../shared/gdpPolicy';
import { ScopeNotice, useProgramExemptions } from './GdpScope';
import { TierBuildUp } from './TierBuildUp';
import { TimeField } from './TimeField';

const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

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

/** Program delay of one captured flight: shows the figure in use; typing another replaces it, clearing goes back.
 *  The value is taken when the box is left (or Enter), so a figure can be retyped digit by digit. */
function DelayCell({ row, label, onCommit }: { row: EvalRow; label: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input className={`gde-dly${row.fig === 'typed' ? ' typed' : ''}${row.delayEff == null ? ' none' : ''}`} type="number" min={0} max={999} inputMode="numeric" placeholder="?"
      data-dly={row.acid} aria-label={label} value={draft ?? (row.delayEff ?? '')}
      onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)}
      onBlur={() => { if (draft != null) { onCommit(draft); setDraft(null); } }}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); else if (e.key === 'Escape') setDraft(null); }} />
  );
}

export function GdpEval({ icao, d, tz, now }: { icao: string; d: DemandAirport; tz: string; now: number }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const demo = prefs.demo;
  const tiersResp = useTiers();
  const original = tiersResp?.tiers?.[icao] ?? [];

  // ---------------------------------------------------------------- form (defaults from what is known)
  const model = prefs.gdpForm[icao];
  const stored = prefs.gdpEval[icao];
  const defaults = (): GdpEvalForm => {
    const tier = publishedTiers(original, icao, activeUpdate(tiersResp?.update, icao, Math.floor(now / H) * H))[0] ?? null;
    let start: number, end: number, rate: number;
    let tierName: string | null = tier?.name ?? null, scopeText: string = tier?.scope ?? "";
    if (model) { start = Date.parse(model.start); end = Date.parse(model.end); rate = model.rate; tierName = model.tier; scopeText = model.scopeText || scopeText; }
    else { start = Math.floor(now / H) * H; end = start + 4 * H; rate = d.defaultAar ?? 0; }
    return { followTier: model ? (model.followTier ?? (model.adv ? false : undefined)) : true, start: new Date(start).toISOString(), end: new Date(end).toISOString(), rate, byHour: model?.byHour ?? {}, tier: tierName, scopeText, source: 'fsm', fsmText: '', hasHeader: true, mapping: null, period: 'prev', from: new Date(start).toISOString(), to: new Date(start + H).toISOString(), by: 'arr', v: 3, delays: {}, emptyAsZero: false, overrides: {} };
  };
  // set-ups kept from before: 1.48 took the period by CTA (now by arrival time); 1.52 makes the FSM list the source (once)
  const form: GdpEvalForm = stored ? (stored.v === 3 ? stored : { ...stored, by: (stored.v ?? 0) < 2 && (stored.by === 'cta' || stored.by === 'eta') ? 'arr' : stored.by, source: 'fsm', v: 3 }) : defaults();
  const set = (p: Partial<GdpEvalForm>) => patch({ gdpEval: { ...prefs.gdpEval, [icao]: { ...form, ...p } } });
  // the program (times, scope, AARs) is kept on this device until the user starts a new one (1.54)
  const setProgram = (p: Partial<GdpEvalForm>) => set({ ...p, programAt: new Date().toISOString() });
  // any minute (typed); the end is exclusive
  const start = Date.parse(form.start), end = Math.max(start + 60_000, Date.parse(form.end));
  const update = activeUpdate(tiersResp?.update, icao, start);
  const tiers = publishedTiers(original, icao, update);
  const { preset: tierScope, text: scopeText, edited, retired, missing } = formScope(form, tiers, original, icao, update);
  const exemptions = useProgramExemptions(icao, update, start, end);
  const applyTrial = distanceTrial(update) && isTrialTier(form.tier) && !edited && !missing;
  const chooseTier = (tier: string | null) => {
    const preset = tiers.find(x => x.name === tier);
    setProgram({ tier, scopeText: preset?.scope ?? scopeText, followTier: !!preset });
  };
  const scope = useMemo(() => parseScope(scopeText), [scopeText]);

  // ---------------------------------------------------------------- FSM table
  const table = useMemo(() => parseTable(form.fsmText, form.hasHeader), [form.fsmText, form.hasHeader]);
  const cols: ColKey[] = form.mapping && form.mapping.length === table.headers.length ? (form.mapping as ColKey[]) : detectColumns(table.headers);
  const fsmFlights = useMemo(() => flightsFromTable(table, cols, start), [table, cols.join(','), start]);
  // arrivals and program delays: the FSM list only
  const flights: EvalFlight[] = fsmFlights;
  const fsmEmpty = fsmFlights.length === 0;
  const hasCenter = cols.includes('center');
  // the time that puts a flight in the period: its arrival (actual once landed, else CTA, else ETA) by default
  const byOpts: PeriodBy[] = table.headers.length > 0
    ? (['arr', 'cta', 'eta', 'ctd', 'etd', 'all'] as PeriodBy[]).filter(k => k === 'all' || (k === 'arr' ? cols.includes('eta') || cols.includes('cta') : cols.includes(k as ColKey)))
    : ['arr', 'cta', 'all'];
  const by: PeriodBy = byOpts.includes(form.by) ? form.by : byOpts.includes('arr') ? 'arr' : 'all';
  const byLabel = (k: PeriodBy) => (k === 'arr' ? t('ge.by.arr') : k === 'all' ? t('ge.allRows') : k === 'ctd' ? 'CTD/EDCT' : k.toUpperCase());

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
  const delays = form.delays ?? {};
  const individual = applyTrial ? { matches: exemptions.matches, start, end } : undefined;
  const params = { scope, individual, from, to, by, emptyAsZero: form.emptyAsZero, overrides: form.overrides, hasCenter, delays };
  const r = useMemo(() => evaluate(flights, params), [flights, scopeText, applyTrial, exemptions.matches, start, end, from, to, by, form.emptyAsZero, form.overrides, hasCenter, form.delays]);
  const hourly = useMemo(() => hourlyLog(flights, { scope, individual, by, emptyAsZero: form.emptyAsZero, overrides: form.overrides, hasCenter, delays }, start, Math.min(Math.max(now, start + H), end)), [flights, scopeText, applyTrial, exemptions.matches, start, end, by, form.emptyAsZero, form.overrides, form.delays, start, end, Math.floor(now / 60_000)]);
  /** a typed delay replaces the flight's figure; an empty box, or the same number, goes back to it */
  const typeDelay = (x: EvalRow, v: string) => {
    const next = { ...delays };
    const n = v.trim() === '' ? null : Math.round(Number(v));
    if (n == null || !Number.isFinite(n) || n < 0 || n === x.delay) delete next[x.key]; else next[x.key] = n;
    set({ delays: next });
  };
  const rateAt = (h: number) => form.byHour[new Date(h).toISOString()] ?? form.rate;
  const arrivals = useMemo(() => {
    const out: Array<{ h: number; rate: number; planned: number; landed: number }> = [];
    for (let h = Math.floor(start / H) * H; h < end; h += H) {
      const inH = (x: number | null) => x != null && x >= h && x < h + H;
      out.push({ h, rate: rateAt(h), planned: flights.filter(x => !x.cancelled && inH(x.cta ?? x.eta)).length, landed: flights.filter(x => x.arrived && inH(x.eta)).length });
    }
    return out;
  }, [flights, start, end, form.rate, form.byHour]);

  // ---------------------------------------------------------------- formatting, report
  const z = (ms: number | null) => (ms == null ? '—' : f.time(new Date(ms).toISOString(), tz));
  const zEnd = (ms: number) => z(ms - 60_000);
  // a period within one day: "2330Z–2359Z"; across days, each end with its day: "Sun 6 2330Z – Mon 7 0059Z"
  const dayOf = (ms: number) => f.date(new Date(ms).toISOString(), tz, { weekday: 'short', day: 'numeric' });
  const span = (a: number, b: number) => {
    const u = b - 60_000;
    return dayOf(a) === dayOf(u) ? { a: z(a), b: z(u) } : { a: `${dayOf(a)} ${z(a)} `, b: ` ${dayOf(u)} ${z(u)}` };
  };
  const longH = Math.round((to - from) / H);
  /** one decimal, written the way the language writes it ("41.0", « 41,0 ») */
  const d1 = (n: number) => (f.lang === 'fr' ? n.toFixed(1).replace('.', ',') : n.toFixed(1));
  const runs = periodRates(from, to, form.rate, form.byHour);
  const rates = runs.map(x => x.rate);
  const aarShort = rates.length ? (Math.min(...rates) === Math.max(...rates) ? String(rates[0]) : `${Math.min(...rates)}–${Math.max(...rates)}`) : '—';
  const tierLabel = form.tier && !retired && !missing ? `${form.tier}${edited ? ` (${t('gdp.edited')})` : ''}` : t('gdp.custom');
  const figName = (k: 'typed' | 'fsm' | 'zero') => t(`ge.fig.${k}`);
  const figParts = (['fsm', 'typed', 'zero'] as const).filter(k => r.bySource[k] > 0).map(k => `${figName(k)} ${r.bySource[k]}`).concat(r.noFigure ? [`${t('ge.fig.unknown')} ${r.noFigure}`] : []);
  const sourceLabel = `${t('ge.src.fsm')}${figParts.length ? ` · ${t('ge.figs')}: ${figParts.join(', ')}` : ''}`;
  const matched = r.rows.filter(x => x.individual).map(flightRef);
  const report = reportText({ icao, tier: tierLabel, scopeText, start, end, from, to, by, source: sourceLabel, r, fmt: ms => z(ms), levelName: n => t(`gdp.lvl.${n}`), aar: aarText(runs, ms => z(ms)) }) + (matched.length ? '\n' + t('sc.count', { n: matched.length }) : '');
  const [reportEdit, setReportEdit] = useState<string | null>(null);
  useEffect(() => setReportEdit(null), [report]);
  const [copied, setCopied] = useState(false);
  const [sortBy, setSortBy] = useState<'time' | 'delay'>('time');
  // "Clear all": everything entered for this airport goes, and the page starts from an empty evaluation
  const [clearAsk, setClearAsk] = useState(false);
  const [cleared, setCleared] = useState(false);
  useEffect(() => { setClearAsk(false); setCleared(false); }, [icao]);
  useEffect(() => { if (!cleared) return; const id = setTimeout(() => setCleared(false), 8000); return () => clearTimeout(id); }, [cleared]);
  const tierOf = (x: { center: string; origin: string }) => smallestTier(x, tiers);
  const downloadCsv = () => {
    const blob = new Blob([toCsv(r, tierOf, ms => (ms == null ? '' : new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'Z'))], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${icao}-gdp-evaluation-${new Date(from).toISOString().slice(0, 13).replace(/[-T]/g, '')}Z.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------------------------------------------------------------- photo import
  const provider = useAIProvider();
  const [photos, setPhotos] = useState<File[]>([]);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrMsg, setOcrMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController|null>(null);
  const stopReading = () => {
    reading.current?.abort(); reading.current=null;
    setOcrBusy(false); setOcrMsg(null);
  };
  useLayoutEffect(()=>{ setPhotos([]); },[icao]);
  useLayoutEffect(()=>{
    stopReading();
    return ()=>reading.current?.abort();
  },[icao,provider]);
  const stagePhotos = (files:File[]) => {
    if(!files.length || reading.current) return;
    setPhotos(files);
    setOcrMsg(null);
  };
  const readPhotos = async () => {
    if (reading.current || !photos.length) return;
    const controller=new AbortController();
    reading.current=controller;
    const signal=controller.signal;
    setOcrBusy(true); setOcrMsg(null);
    try {
      let count=0;
      for(const file of photos){
        const image = await toJpeg(file);
        signal.throwIfAborted();
        const res = await fetch('/api/ocr', { method:'POST', signal, credentials:'same-origin',
          headers:{'content-type':'application/json', ...aiHeaders(provider)}, body:JSON.stringify({image,mediaType:'image/jpeg'}) });
        const j=await res.json().catch(()=>({}));
        signal.throwIfAborted();
        if (!res.ok) {
          const reason = aiFailure(res.status,prefs.lang,provider) ?? t('ge.ocrError');
          setOcrMsg(reason + (res.status===501 ? ' '+t('ge.pasteInstead') : ''));
          return;
        }
        const text=String(j.text??'').trim();
        if(!text){ setOcrMsg(t('ge.ocrEmpty')); return; }
        // Append to the latest table so additional photos and edits made while waiting survive.
        const all=usePersist.getState().prefs.gdpEval;
        const current=all[icao]??form;
        const old=current.fsmText.trim();
        const lines=text.split('\n');
        if(old && current.hasHeader && detectColumns(parseTable(lines[0]).headers).some(k=>k!=='ignore')) lines.shift();
        const added=lines.join('\n');
        patch({gdpEval:{...all,[icao]:{...current,fsmText:old?old+'\n'+added:added,mapping:null}}});
        setPhotos(rest=>rest.slice(1));
        count+=lines.length-(!old && current.hasHeader ? 1 : 0);
        setOcrMsg(aiName(provider)+' · '+(j.complete===false?t('ge.ocrPartial'):t('ge.ocrDone',{n:count})));
        if(j.complete===false) return;
      }
    } catch { if(!signal.aborted) setOcrMsg(t('ge.ocrError')); }
    finally { if(reading.current===controller){reading.current=null;setOcrBusy(false);} }
  };

  const geq = r.noFigure > 0 ? '≥ ' : '';
  const lvl = r.impact ? t(`gdp.lvl.${r.impact.name}`) : '—';
  const figLabel = (x: EvalRow) => (x.fig === 'typed' || x.fig === 'fsm' || x.fig === 'zero' ? figName(x.fig) : t('ge.fig.unknown'));
  // An empty evaluation: not taken from the GDP model nor guessed from the arrivals ("Use the model's program" brings the model back).
  // "Clear all": the evaluation work goes (period, FSM list, typed delays, ticks, report edits); the program stays
  const doClear = () => {
    stopReading(); setPhotos([]);
    const s0 = Math.floor(now / H) * H;
    exemptions.save([]);
    const blank: GdpEvalForm = { followTier: form.followTier, start: form.start, end: form.end, rate: form.rate, byHour: form.byHour, tier: form.tier, scopeText, programAt: form.programAt, adv: form.adv ?? null,
      source: 'fsm', fsmText: '', hasHeader: true, mapping: null, period: 'prev', from: iso(s0), to: iso(s0 + H), by: 'arr', v: 3, delays: {}, emptyAsZero: false, overrides: {} };
    patch({ gdpEval: { ...prefs.gdpEval, [icao]: blank } });
    setReportEdit(null); setOcrMsg(null); setSortBy('time'); setCopied(false);
    setClearAsk(false); setCleared(true);
  };
  // "New program": the program goes (an empty one at the current hour, not taken from the model); the evaluation stays
  const [newAsk, setNewAsk] = useState(false);
  const doNewProgram = () => {
    exemptions.save([]);
    const s0 = Math.floor(now / H) * H;
    const tier = publishedTiers(original, icao, activeUpdate(tiersResp?.update, icao, s0))[0] ?? null;
    set({ followTier: true, start: iso(s0), end: iso(s0 + 4 * H), rate: d.defaultAar ?? 0, byHour: {}, tier: tier?.name ?? null, scopeText: tier?.scope ?? '', programAt: undefined, adv: null });
    setNewAsk(false); setAdvOpen(false);
  };
  // the program from a pasted advisory: window, AAR of each hour, scope
  const [advOpen, setAdvOpen] = useState(false);
  const [advText, setAdvText] = useState('');
  const [advMsg, setAdvMsg] = useState<string | null>(null);
  const applyAdv = () => {
    const a = parseAdvisory(advText, new Date(now));
    if (!a) { setAdvMsg(t('gdp.adv.bad')); return; }
    if (!sameAirport(a, icao)) { setAdvMsg(t('ge.prog.advOther', { a: a.airport ?? '?', b: icao })); return; }
    setProgram({ ...datedAdvisory(a, original, icao, tiersResp?.update), followTier: false, adv: { number: a.number, proposed: a.proposed, avg: a.avgDelay } });
    setAdvOpen(false); setAdvText(''); setAdvMsg(null); setNewAsk(false);
  };
  useEffect(() => { setNewAsk(false); setAdvOpen(false); setAdvMsg(null); }, [icao]);
  return (
    <div className="gdp gde">
      <div className="gde-top">
        {cleared && <span className="small muted" role="status" data-ge-cleared>{t('ge.cleared')}</span>}
        <button className="btn btn-sm" data-ge-clear aria-expanded={clearAsk} onClick={() => { setClearAsk(a => !a); }}>{t('ge.clearAll')}</button>
      </div>
      {clearAsk && (
        <div className="note warn gde-clear" role="group" aria-label={t('ge.clearAll')} data-ge-clear-ask>
          <p><b>{t('ge.clearAsk', { a: icao })}</b></p>
          <p className="small">{t('ge.clearWhat')}</p>
          <div className="gde-clear-btns">
            <button className="btn btn-sm btn-ack" data-ge-clear-do onClick={doClear}>{t('ge.clearDo')}</button>
            <button className="btn btn-sm btn-quiet" onClick={() => setClearAsk(false)}>{t('nt.cancel')}</button>
          </div>
        </div>
      )}
      {/* 1. program */}
      <section className="gde-step">
        <h3><span className="gde-n">1</span>{t('ge.program')}</h3>
        <p className="small muted" data-ge-prog>
          {form.programAt ? t('ge.prog.kept', { t: f.timeDay(form.programAt, tz, new Date(now).toISOString()) }) : t('ge.prog.none')}
          {form.adv ? ` ${t('ge.prog.fromAdv', { n: form.adv.number ?? '—', k: form.adv.proposed ? t('gdp.adv.proposed') : t('gdp.adv.issued') })}` : ''}
        </p>
        {form.programAt && now >= end && <p className="note warn small" data-ge-ended>{t('ge.prog.ended', { t: zEnd(end) })}</p>}
        <div className="row-gap gde-prog-btns">
          <button className={`btn btn-sm${advOpen ? ' on' : ''}`} data-ge-adv-open aria-expanded={advOpen} onClick={() => { setAdvOpen(o => !o); setAdvMsg(null); setNewAsk(false); }}>{t('gdp.adv.paste')}</button>
          {model && <button className="btn btn-sm" data-ge-use-model onClick={() => setProgram({ start: model.start, end: model.end, rate: model.rate, byHour: model.byHour, tier: model.tier, scopeText: model.scopeText, followTier: model.followTier, adv: model.adv ? { number: model.adv.number, proposed: model.adv.proposed, avg: model.adv.avg } : null })}>{t('ge.useModel')}</button>}
          <button className="btn btn-sm btn-quiet" data-ge-new aria-expanded={newAsk} onClick={() => { setNewAsk(a => !a); setAdvOpen(false); }}>{t('ge.prog.new')}</button>
        </div>
        {advOpen && (
          <div className="gdp-adv" data-ge-adv>
            <textarea rows={6} value={advText} onChange={e => setAdvText(e.target.value)} placeholder={t('gdp.adv.ph')} aria-label={t('gdp.adv.paste')} spellCheck={false} />
            <div className="row-gap">
              <button className="btn btn-sm mail-pri" data-ge-adv-apply onClick={applyAdv} disabled={!advText.trim()}>{t('ge.prog.advApply')}</button>
              <span className="small muted">{t('ge.prog.advHelp')}</span>
            </div>
            {advMsg && <p className="note warn small" role="alert">{advMsg}</p>}
          </div>
        )}
        {newAsk && (
          <div className="note warn gde-clear" role="group" aria-label={t('ge.prog.new')} data-ge-new-ask>
            <p><b>{t('ge.prog.newAsk', { a: icao })}</b></p>
            <p className="small">{t('ge.prog.newWhat')}</p>
            <div className="gde-clear-btns">
              <button className="btn btn-sm btn-ack" data-ge-new-do onClick={doNewProgram}>{t('ge.prog.new')}</button>
              <button className="btn btn-sm btn-quiet" onClick={() => setNewAsk(false)}>{t('nt.cancel')}</button>
            </div>
          </div>
        )}
        <div className="gdp-form">
          <TimeField id="start" label={t('gdp.start')} value={start} tz={tz} now={now} onChange={s => setProgram({ start: iso(s), end: iso(end > s ? end : s + H) })} />
          <TimeField id="end" label={t('ge.endUntil')} value={end} tz={tz} now={now} end min={start} onChange={e => setProgram({ end: iso(e) })} />
          <label className="gdp-f"><span>{t('gdp.rate')}</span>
            <input type="number" min={1} max={120} inputMode="numeric" value={form.rate || ''} aria-invalid={form.rate > 0 ? undefined : true} data-ge-rate onChange={e => { const n = Number(e.target.value); if (n > 0) setProgram({ rate: n }); }} />
          </label>
          <label className="gdp-f"><span>{t('gdp.tier')}</span>
            <select value={retired ? '' : form.tier ?? ''} onChange={e => chooseTier(e.target.value || null)}>
              {tiers.map(x => <option key={x.name} value={x.name}>{x.name}</option>)}
              <option value="">{t('gdp.custom')}</option>
            </select>
          </label>
        </div>
        <div className="gdp-scope">
          <label>
            <span className="small">{t('gdp.facilities')}{edited && <span className="tag tag-warn">{t('gdp.edited')}</span>}</span>
            <textarea rows={2} value={scopeText} onChange={e => setProgram({ scopeText: e.target.value, followTier: false })} spellCheck={false} aria-label={t('gdp.facilities')} />
          </label>
          {edited && <button className="btn btn-sm" onClick={() => setProgram({ scopeText: tierScope!, followTier: true })}>{t('gdp.resetTier')}</button>}
          <TierBuildUp tiers={tiers} selected={form.tier} onSelect={chooseTier} />
          <p className="small muted">{tiersResp == null ? t('loading') : update ? t('sc.source') : tiersResp.configured ? t('gdp.tiersSource') : t('gdp.tiersMissing')}</p>
        </div>
        <ScopeNotice icao={icao} update={update} tier={edited && !missing ? 'custom' : form.tier} data={exemptions} applied={matched}
          missing={missing} retired={retired} error={!!(tiersResp?.updateError || tiersResp?.error)} incomplete={!original.length && !distanceTrial(update)} />
        <AarByHour start={start} end={end} rate={form.rate} byHour={form.byHour} onChange={byHour => setProgram({ byHour })} z={ms => z(ms)} />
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
          <Seg label={t('ge.by')} small value={by} onChange={x => set({ by: x })} options={byOpts.map(k => ({ v: k, label: byLabel(k) }))} />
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
        <p className="small muted" data-ge-period>{t('ge.periodIs', { ...span(from, to), by: by === 'arr' || by === 'all' ? byLabel(by).toLowerCase() : byLabel(by) })}</p>
        {to - from > 24 * H && <p className="note warn small" role="status" data-ge-long>{t('ge.longPeriod', { h: longH, ...span(from, to) })}</p>}
        {end > start && (to <= start || from >= end
          ? <p className="note warn small" role="status" data-ge-outside="all">{t('ge.outside', span(start, end))}</p>
          : (from < start || to > end) && <p className="small muted" role="status" data-ge-outside="part">{t('ge.partOutside', span(start, end))}</p>)}
        <p className="small" data-ge-aar-period><b>{t('ge.periodAarIs', { ...span(from, to), r: aarText(runs, ms => z(ms)).replace(/^AAR /, '') })}</b> {t('ge.periodAarFrom')}</p>
      </section>

      {/* 3. arrivals and program delays */}
      <section className="gde-step">
        <h3><span className="gde-n">3</span>{t('ge.flights')}</h3>
        <p className="small" data-ge-how>{t('ge.howFsm')}</p>
        <div className="gde-fsm">
          <div className="row-gap">
            <button className="btn btn-sm" disabled={ocrBusy} onClick={() => fileRef.current?.click()}><Icon.plus />{t('ge.readPhoto')}</button>
            <button className="btn btn-sm" disabled={ocrBusy} onClick={() => camRef.current?.click()}>{t('ge.takePhoto')}</button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={e => { stagePhotos(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { stagePhotos(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            {ocrBusy && <span className="small muted">{t('ge.reading')}</span>}
            {form.fsmText && <button className="btn btn-sm btn-quiet" disabled={ocrBusy} onClick={() => set({ fsmText: '', mapping: null, overrides: {} })}>{t('ge.clear')}</button>}
          </div>
          {photos.length>0 && <div className="row-gap">
            <span className="small muted">{t('ge.staged',{n:photos.length})}</span>
            {!ocrBusy && <button className="btn btn-sm primary" data-ge-ocr type="button" onClick={readPhotos}>
              {t('ge.sendPhotos',{provider:aiName(provider)})}</button>}
            <button className="btn btn-sm btn-quiet" type="button" onClick={()=>{stopReading();setPhotos([]);}}>
              {t(ocrBusy?'ask.stop':'ge.removePhotos')}</button>
          </div>}
          {ocrMsg && <p className="note small" role="status">{ocrMsg}</p>}
          <textarea className="gde-paste" rows={form.fsmText ? 6 : 3} value={form.fsmText} placeholder={t('ge.pastePh')} spellCheck={false} aria-label={t('ge.pasteLabel')}
            onChange={e => set({ fsmText: e.target.value, mapping: null })}
            onPaste={e => { const img = Array.from(e.clipboardData.items).find(i => i.type.startsWith('image/')); if (img) { e.preventDefault(); const file = img.getAsFile(); if (file) stagePhotos([file]); } }} />
          {form.fsmText.trim() !== '' && <label className="small gde-chk"><input type="checkbox" checked={form.hasHeader} onChange={e => set({ hasHeader: e.target.checked, mapping: null })} /> {t('ge.firstHeaders')}</label>}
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
        <label className="small gde-chk"><input type="checkbox" checked={form.emptyAsZero} onChange={e => set({ emptyAsZero: e.target.checked })} /> {t('ge.emptyAsZero')}</label>
      </section>

      {/* 4. the count, the sum, the division */}
      <section className="gde-step gde-res" aria-label={t('gdp.results')}>
        <h3><span className="gde-n">4</span>{t('ge.results', span(from, to))}</h3>
        <div className={`gde-banner imp-${r.impact?.tone ?? 'ok'}`}>
          <span className="eyebrow">{t('ge.impact')}</span>
          <b>{r.impact ? `${geq}${lvl}` : '—'}</b>
          <span data-ge-maths>{r.avg != null ? t(r.noFigure ? 'ge.mathsMin' : 'ge.maths', { t: r.total, n: r.captured, a: d1(r.avg), k: r.noFigure }) : t(fsmEmpty ? 'ge.fsmEmpty' : 'ge.nothing')}</span>
        </div>
        <div className="d-kpis gde-kpis">
          <div className="d-kpi" data-ge-kpi="arr"><span className="eyebrow">{t('ge.k.arr')}</span><b>{r.arrivals}</b><small>{t('ge.k.out', { n: r.outOfScope })}</small></div>
          <div className="d-kpi in" data-ge-kpi="cap"><span className="eyebrow">{t('ge.k.cap')}</span><b>{r.captured}</b><small>{t('ge.k.capHint')}</small></div>
          <div className="d-kpi" data-ge-kpi="total"><span className="eyebrow">{t('ge.k.total')}</span><b>{geq}{r.total}</b><small>min</small></div>
          <div className="d-kpi" data-ge-kpi="avg"><span className="eyebrow">{t('gdp.avg')}</span><b>{r.avg != null ? `${geq}${Math.round(r.avg)}` : '—'}</b><small>{r.avg != null ? `${r.total} ÷ ${r.captured} = ${d1(r.avg)} min` : ''}</small></div>
          <div className="d-kpi" data-ge-kpi="aar"><span className="eyebrow">AAR</span><b>{aarShort}</b><small>{t('ge.aarCap', { n: aarCapacity(runs) })}</small></div>
        </div>
        <ul className="d-points">
          {r.noFigure > 0 && <li className="warn" data-ge-nofig>{t('ge.noFigure', { n: r.noFigure })}</li>}
          {r.emptyCenter > 0 && <li className="warn">{t('ge.emptyCenter', { n: r.emptyCenter })}</li>}
          {!hasCenter && !fsmEmpty && <li className="warn">{t('ge.noCenter')}</li>}
          {r.cancelled > 0 && <li>{t('ge.cancelled', { n: r.cancelled })}</li>}
          {r.noTime > 0 && by !== 'all' && <li className="muted">{t('ge.noTime', { n: r.noTime, by: byLabel(by) })}</li>}
          {figParts.length > 0 && <li className="muted" data-ge-figs>{t('ge.figs')}: {figParts.join(' · ')}</li>}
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
            <thead><tr><th>{by === 'all' ? 'CTA/ETA' : by === 'arr' ? t('ge.arrCol') : byLabel(by)}</th><th>{t('dc.flight')}</th><th>{t('dc.origin')}</th><th>DCENTR</th><th className="gde-tier">{t('ge.smallestTier')}</th><th className="num">{t('ge.pgmDelay')}</th><th>{t('ge.captured')}</th></tr></thead>
            <tbody>
              {(sortBy === 'delay' ? [...r.rows].sort((a, b) => Number(b.captured) - Number(a.captured) || (b.delayEff ?? -1) - (a.delayEff ?? -1) || (a.at ?? 0) - (b.at ?? 0)) : r.rows).map(x => (
                <tr key={x.id} className={`${x.captured ? 'in' : ''}${x.manual ? ' manual' : ''}${x.cancelled ? ' cnx' : ''}`}>
                  <td className="mono">{z(x.at)}</td>
                  <td className="mono"><b>{x.acid}</b>{x.aka?.length ? <small className="muted" data-aka> {t('ge.aka', { list: x.aka.join(', ') })}</small> : null}{x.cancelled && <span className="tag">CNX</span>}</td>
                  <td className="mono">{x.origin}</td>
                  <td className={`mono${x.emptyCenter ? ' bad' : ''}`}>{x.center || '—'}</td>
                  <td className="mono small gde-tier">{tierOf(x) ?? '—'}</td>
                  <td className="num gde-dc">
                    {x.captured ? <DelayCell row={x} label={t('ge.delayFor', { a: x.acid })} onCommit={v => typeDelay(x, v)} /> : <span className="muted">{x.delayEff ?? '—'}</span>}
                    {(x.captured || x.delayEff != null) && <small className={`gde-fig f-${x.fig ?? 'none'}`} data-fig={x.fig ?? 'none'}>{figLabel(x)}</small>}
                  </td>
                  <td><label className="gde-in"><input type="checkbox" checked={x.inScope} disabled={x.individual} onChange={e => { const ov = { ...form.overrides }; if (e.target.checked === x.auto) delete ov[x.id]; else ov[x.id] = e.target.checked; set({ overrides: ov }); }} aria-label={t('ge.inScopeFor', { a: x.acid })} />{x.individual && <span className="tag tag-info">{t('sc.individual')}</span>}{x.manual && <span className="tag tag-warn">{t('ge.manual')}</span>}</label></td>
                </tr>
              ))}
              {!r.rows.length && <tr><td colSpan={7} className="muted" data-ge-norows>{t(fsmEmpty ? 'ge.fsmEmpty' : 'ge.noRows')}</td></tr>}
            </tbody>
            {r.captured > 0 && <tfoot><tr><td colSpan={4}>{t('ge.footer', { n: r.captured })}</td><td className="gde-tier" /><td className="num"><b>{geq}{r.total}</b></td><td>{t('ge.avgShort', { a: `${geq}${r.avg != null ? d1(r.avg) : '—'}` })}</td></tr></tfoot>}
          </table>
        </div>
        {r.captured > 0 && <p className="small muted">{t('ge.delayHint')}</p>}
        {/* recap of the period under the list */}
        {r.rows.length > 0 && (
          <dl className="gde-recap" data-ge-recap aria-label={t('ge.recap')}>
            <div><dt>{t('ge.rc.arr')}</dt><dd>{r.arrivals}</dd></div>
            <div className="in"><dt>{t('ge.rc.scope')}</dt><dd>{r.captured}</dd></div>
            <div><dt>{t('ge.rc.total')}</dt><dd>{geq}{r.total} min</dd></div>
            <div><dt>{t('ge.rc.avg')}</dt><dd>{r.avg != null ? <>{geq}{d1(r.avg)} min<small>{r.total} ÷ {r.captured}</small></> : '—'}</dd></div>
            <div><dt>{t('ge.rc.max')}</dt><dd>{r.max != null ? <>{r.max} min<small>{r.maxAcid}</small></> : '—'}</dd></div>
            <div className={`rc-imp imp-${r.impact?.tone ?? 'ok'}`}><dt>{t('ge.impact')}</dt><dd>{r.impact ? `${geq}${lvl}` : '—'}</dd></div>
          </dl>
        )}
      </section>

      <Disclosure summary={<>{t('ge.hourlyLog')} ({hourly.length})</>} open>
        <div className="scroll">
          <table className="xwtab d-htab">
            <thead><tr><th>{t('dc.hour')}</th><th className="num">AAR</th><th className="num">{t('ge.hl.arr')}</th><th className="num">{t('ge.captured')}</th><th className="num">{t('gdp.totalCol')}</th><th className="num">{t('gdp.avgCol')}</th><th>{t('ge.impact')}</th><th>{t('ge.trend')}</th></tr></thead>
            <tbody>
              {hourly.map(h => (
                <tr key={h.start}>
                  <td className="mono">{z(Math.max(h.start, start))}–{zEnd(Math.min(h.start + H, end))}</td><td className={`num${rateAt(h.start) !== form.rate ? ' changed' : ''}`}>{rateAt(h.start)}</td><td className="num">{h.arrivals}</td><td className="num">{h.captured}</td><td className="num">{h.noFigure ? '≥ ' : ''}{h.total}</td>
                  <td className="num">{h.avg != null ? `${h.noFigure ? '≥ ' : ''}${Math.round(h.avg)}` : '—'}</td>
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
