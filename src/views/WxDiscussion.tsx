// Weather discussion by the selected provider, on request only.
// The server gathers METAR/TAF, the GFA charts covering the period, AIRMET/SIGMET, PIREPs, upper winds and the ECCC
// public forecast; the browser adds the ATIS and runways it knows. The answer streams in as plain text.
import { signature, windowText, type Snapshot } from '../savedBriefing';
import { SavedStatus, useSavedBriefing } from '../components/SavedBriefing';
import { useLayoutEffect, useRef, useState } from 'react';
import { aiFailure, aiHeaders, aiName, useAIProvider } from '../ai';
import { readBriefing } from '../aiReply';
import { allEnds, getAirport } from '../airports';
import { limitsFor } from '../../shared/wind';
import { splitBriefing } from '../../shared/wxdisc';
import type { DemandAirport } from '../../shared/aadc';
import { bedpostAirports } from './MapBedposts';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist, type WxDiscPrefs } from '../store';
import { Icon, Seg, useFmt } from '../ui';
import { BriefText } from './CapacityCheck';
import { AnalysisQuestions } from '../components/AnalysisQuestions';
import { TimeField } from './TimeField';

const H = 3600_000;
/** The period for a preset: from the start of the current hour. */
export function presetPeriod(preset: WxDiscPrefs['preset'], now: number, custom: { from: string; to: string }): [number, number] {
  const h0 = Math.floor(now / H) * H;
  if (preset === 'n6') return [h0, h0 + 6 * H];
  if (preset === 'n12') return [h0, h0 + 12 * H];
  if (preset === 'n24') return [h0, h0 + 24 * H];
  const a = Date.parse(custom.from), b = Date.parse(custom.to);
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? [a, b] : [h0, h0 + 6 * H];
}

export function WxDiscussion({ v, views, now, focusIcao }: { v: AirportView; views: AirportView[]; now: number; focusIcao?: string }) {
  const t = useT();
  const provider = useAIProvider();
  const f = useFmt();
  const lang = usePersist(s => s.prefs.lang);
  const demo = usePersist(s => s.prefs.demo);
  const saved = usePersist(s => s.prefs.wxDisc);
  const [local, setLocal] = useState(() => ({ ...saved, other: '' }));
  const p = focusIcao ? local : saved;
  const wl = usePersist(s => s.prefs.windLimits);
  const wlAp = usePersist(s => s.prefs.windLimitsAp);
  const setPref = usePersist(s => s.setPref);
  const set = (x: Partial<WxDiscPrefs>) => focusIcao ? setLocal(prev => ({ ...prev, ...x })) : setPref('wxDisc', { ...p, ...x });
  const [otherText, setOtherText] = useState(p.other);
  const icao = focusIcao || p.other || v.icao;
  const view = views.find(x => x.icao === icao) ?? null;
  const ap = view?.ap ?? getAirport(icao) ?? null;
  const tz = view?.tz ?? ap?.tz ?? 'UTC';
  const [from, to] = presetPeriod(p.preset, now, p);
  const scope = `${icao}|${from}|${to}|${lang}|${demo}`;
  const store = useSavedBriefing('wx',icao,demo);
  const key = store.key;
  const sig = signature([scope,view?.metar?.raw,view?.taf?.raw,view?.atis?.raw,view?.atisStale,view?.metarStale,view?.tafExpired,view?.limits,view?.rsc,view?.arr,view?.dep]);
  const [preview,setDisc] = useState<Snapshot|null>(null);
  const disc = store.value ?? preview;
  const stale = !!disc && (disc.sig!==sig || disc.provider!==provider || now>=disc.to);
  const [st, setSt] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const [copied, setCopied] = useState(false);
  const [briefCopied, setBriefCopied] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setDisc(null); setSt({ loading:false }); setCopied(false); setBriefCopied(false);
    return () => ctl.current?.abort();
  }, [key]);

  const setPeriod = (a: number, b: number) => set({ preset: 'custom', from: new Date(a).toISOString(), to: new Date(b > a ? b : a + H).toISOString() });
  const z = (ms: number) => `${f.time(new Date(ms).toISOString(), tz)}`;
  const span = `${z(from)}–${z(to - 60_000)}${f.mode === 'utc' ? '' : ` ${f.zone(new Date(from).toISOString(), tz)}`}`;
  const reportSpan = disc ? windowText(disc) : span;
  const hours = Math.round(((to - from) / H) * 10) / 10;
  const tooLong = to - from > 36 * H;

  const prepare = async (signal: AbortSignal, question = false) => {
    // the airport's bedposts as the map shows them, with positions (NOC positions are on the server, behind the
    // passcode): the briefing speaks of the weather near them
    let bedposts: Array<{ name: string; dir?: string; point: string; lat: number; lon: number }> = [];
    if (ap) {
      let noc: Record<string, { lat: number; lon: number }> = {};
      try { const r = await fetch('/api/tiers?what=bedposts', { signal }); if (r.ok) noc = (await r.json()).positions ?? {}; } catch { /* none */ }
      const lp = usePersist.getState().layerPrefs;
      const dem = (useLive.getState().feeds.demand.data as { airports?: Record<string, { ok: boolean; data?: DemandAirport }> } | null)?.airports;
      const [a] = bedpostAirports([{ icao, ap }], dem, lp.fixPos ?? {}, noc, lp.bpLists ?? {}, !demo, Date.now());
      bedposts = a ? a.points.flatMap(pt => pt.bedposts.map(b => ({ name: b.name, ...(b.dir ? { dir: b.dir } : {}), point: pt.point, lat: pt.lat, lon: pt.lon }))) : [];
    }
    signal.throwIfAborted();
    const current = question && (demo || view?.atisStale) ? null : view;
    const context = {
      bedposts,
      name: ap?.name ?? undefined, lat: ap?.lat, lon: ap?.lon,
      runways: ap ? allEnds(ap).map(e => ({ id: e.end.id, hdg: e.end.hdgTrue })) : [],
      limits: (({ dry, wet, contam, tail }) => ({ dry, wet, contam, tail }))(view?.limits ?? limitsFor(icao, wl, wlAp)),
      ...(current ? { atis: current.atis?.raw ?? null, arr: current.arr, dep: current.dep, rsc: current.rsc.map(r => `${r.rwy} ${r.codes} ${r.desc}`.trim()) } : {}),
    };
    return { icao, lang, from: new Date(from).toISOString(), to: new Date(to).toISOString(), tz, context };
  };

  const run = async (fresh: boolean) => {
    ctl.current?.abort();
    const ac = new AbortController();
    ctl.current = ac;
    setSt({ loading: true });

    try {
      const body = await prepare(ac.signal);
      const r = await fetch('/api/ocr?what=wxdisc', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', ...aiHeaders(provider) }, body: JSON.stringify({ ...body, fresh }) });
      ac.signal.throwIfAborted();
      if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('text/plain') || !r.body) {
        setSt({ loading: false, error: aiFailure(r.status,lang,provider) ?? t(r.status===404?'ask.missing':'ask.error') });
        return;
      }
      let sources: Snapshot['sources'] = [];
      try { sources = JSON.parse(decodeURIComponent(r.headers.get('x-vigie-sources') ?? '[]')); } catch { /* none */ }
      if (!Array.isArray(sources)) sources=[];
      sources=sources.filter(s=>s && typeof s.label==='string' && typeof s.ok==='boolean')
        .map(({k,label,ok,note})=>({k,label,ok,note:typeof note==='string'?note:undefined}));
      const d: Snapshot = { from,to,sig,provider,text: '', model: r.headers.get('x-vigie-model') ?? '', at: r.headers.get('x-vigie-at') ?? new Date().toISOString(), sources, done: false };
      setDisc({ ...d });
      d.text = await readBriefing(r.body,ac.signal,text=>setDisc({ ...d,text }));
      ac.signal.throwIfAborted();
      d.done = true;
      store.save(d);
      setDisc(null);
      setSt({ loading: false });
    } catch {
      if (ac.signal.aborted) return;
      setDisc(null);
      setSt({ loading: false, error: t('ai.incomplete') });
    }
  };
  const applyOther = () => {
    const x = otherText.trim().toUpperCase();
    if (!x || x === v.icao) { set({ other: '' }); setOtherText(''); return; }
    if (/^[A-Z0-9]{4}$/.test(x)) set({ other: x });
  };
  // what leaves the app keeps its origin: made by an AI, when, and from what
  const origin = disc ? t('wd.copyHead', { m: disc.model || 'AI', t: `${new Date(disc.at).toISOString().slice(0, 16).replace('T', ' ')}Z` }) : '';
  const madeFrom = disc?.sources.length ? `\n\n${t('wd.copySources', { x: disc.sources.filter(s => s.ok).map(s => s.label).join(', ') || '—' })}${disc.sources.some(s => !s.ok) ? ` · ${t('ov.missing')}: ${disc.sources.filter(s => !s.ok).map(s => s.label).join(', ')}` : ''}` : '';
  const copyText = disc ? `${icao} — ${reportSpan}\n${origin}\n\n${disc.text.replace(/^## /gm, '')}${madeFrom}` : '';
  // the briefing, read aloud at the ops briefing: shown apart, in bold, with its own Copy button
  const parts = disc?.text ? splitBriefing(disc.text) : null;
  const briefText = parts?.briefing ? `${icao} — ${reportSpan}\n${origin}\n\n${parts.briefing}${madeFrom}` : '';

  return (
    <section className="wd" data-wd aria-busy={st.loading}>
      <div className="wd-ap">
        <span className="small muted">{t('wd.airport')}</span>
        <b className="mono" data-wd-icao>{icao}</b>{ap && <span className="small muted">{ap.name}</span>}
        {!focusIcao && <label className="wd-other">
          <span className="small">{t('wd.other')}</span>
          <input type="text" maxLength={4} autoCapitalize="characters" spellCheck={false} placeholder="ICAO" value={otherText} aria-label={t('wd.otherLabel')}
            onChange={e => setOtherText(e.target.value.toUpperCase())} onKeyDown={e => { if (e.key === 'Enter') applyOther(); }} onBlur={applyOther} />
        </label>}
        {!focusIcao && p.other && <button className="btn btn-sm btn-quiet" onClick={() => { set({ other: '' }); setOtherText(''); }}>{t('wd.backTo', { a: v.icao })}</button>}
      </div>

      <div className="wd-period">
        <Seg label={t('wd.period')} small value={p.preset} onChange={x => set(x === 'custom' ? { preset: 'custom', from: new Date(from).toISOString(), to: new Date(to).toISOString() } : { preset: x })} options={[
          { v: 'n6', label: t('wd.n', { n: 6 }) }, { v: 'n12', label: t('wd.n', { n: 12 }) }, { v: 'n24', label: t('wd.n', { n: 24 }) }, { v: 'custom', label: t('dc.custom') },
        ]} />
        <div className="gdp-form">
          <TimeField id="wd-from" label={t('ge.from')} value={from} tz={tz} now={now} onChange={a => setPeriod(a, to)} />
          <TimeField id="wd-to" label={t('ge.toUntil')} value={to} tz={tz} now={now} end min={from} rollover={36} onChange={b => setPeriod(from, b)} />
        </div>
        <p className="small muted">{t('wd.periodIs', { a: span, h: hours })}{tooLong && <span className="src-warn"> · {t('wd.tooLong')}</span>}</p>
      </div>

      {!tooLong && <AnalysisQuestions kind="wxdisc" icao={icao} period={span} scope={scope} demo={demo}
        dataKey={JSON.stringify([view?.metar?.raw, view?.taf?.raw, view?.atis?.raw, view?.atisStale, view?.limits])}
        reference={disc?.done && !stale && !demo ? disc : null}
        prepare={signal => prepare(signal, true)} />}

      <div className="raw-h">
        <h4>{t('wd.title', { a: icao, p: reportSpan })} · {aiName(disc?.provider ?? provider)}</h4>
        <span className="cc-brief-actions">
          {store.value && <button className="btn btn-sm" data-wd-clear disabled={st.loading} onClick={store.clear}>{lang==='fr'?'Effacer':'Clear'}</button>}
          {disc?.done && <button className="btn btn-sm" data-wd-copy onClick={() => navigator.clipboard?.writeText(copyText).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}><Icon.copy />{copied ? t('gdp.copied') : t('cc.copy')}</button>}
          <button className={`btn btn-sm${st.loading ? ' spin' : ''}`} data-wd-go disabled={!key || st.loading || tooLong} onClick={() => run(Boolean(disc))}><Icon.refresh />{disc ? t('cc.regenerate') : t('wd.write')}</button>
        </span>
      </div>
      <SavedStatus store={store} fr={lang==='fr'} stale={stale}/>
      {!disc && !st.loading && !st.error && <p className="small muted">{t(demo ? 'wd.demo' : 'wd.how',{provider:aiName(provider)})}</p>}
      {st.loading && (!disc?.text || store.value) && <p className="small muted cc-thinking">{t('wd.thinking')}</p>}
      {st.error && <p className="note warn" role="alert">{st.error}</p>}
      {parts?.briefing != null && (
        <div className="wd-brief" data-wd-brief>
          <div className="wd-brief-h">
            <span>{t('wd.brief')}</span>
            {disc?.done && parts.briefing && <button className="btn btn-sm" data-wd-brief-copy onClick={() => navigator.clipboard?.writeText(briefText).then(() => { setBriefCopied(true); setTimeout(() => setBriefCopied(false), 1500); }).catch(() => {})}><Icon.copy />{briefCopied ? t('gdp.copied') : t('cc.copy')}</button>}
          </div>
          {parts.briefing.split(/\n+/).filter(x => x.trim()).map((x, i) => <p key={i}>{x.trim()}</p>)}
        </div>
      )}
      {parts?.rest && <div className="cc-brief"><BriefText text={parts.rest} /></div>}
      {disc?.done && (
        <p className="small muted cc-brief-foot" data-wd-foot>
          {t('wd.by', { m: disc.model, t: f.timeZ(disc.at, tz) })}
          {disc.sources.length > 0 && <> · {t('wd.sources')}: {disc.sources.map((s, i) => <span key={i} className={s.ok ? '' : 'muted'} title={s.note}>{i ? ', ' : ''}{s.ok ? s.label : `${s.label} ✗`}</span>)}</>}
        </p>
      )}
    </section>
  );
}
