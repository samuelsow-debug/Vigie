// Capacity check (Demand & capacity → fourth tab): a written briefing by Claude, on top of Vigie's hour-by-hour check —
// the FSM AAR (as published in the FAA AADC) checked against the ATFM Policy Manual's rates for the configuration the
// wind allows and the weather category, AADC demand, and the delay estimates. The manual's tables come from the
// server (sealed, behind the passcode); the manual's text is added to Claude's request on the server.
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import type { DemandAirport } from '../../shared/aadc';
import { rowLabel, rowShort, runCheck, type AtfmData, type CatKey, type CheckResult, type HourCheck } from '../../shared/capacity';
import type { NotamFeed } from '../api';
import { findEnd, getAirport } from '../airports';
import { condFor, type AirportView } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { Disclosure, Icon, Seg, useFmt } from '../ui';
import { activeUpdate, distanceTrial, publishedTiers, type GdpUpdate } from '../../shared/gdpPolicy';
import { ScopeComparison, ScopeNotice, useProgramExemptions, useProgramLookup } from './GdpScope';
import { useTiers } from './GdpModel';

const H = 3600_000;

interface AtfmResp { configured: boolean; data?: AtfmData; error?: string }
let atfmReq: Promise<AtfmResp> | null = null;
const loadAtfm = () => {
  atfmReq ??= fetch('/api/tiers?what=atfm')
    .then(async r => (r.ok ? ((await r.json()) as AtfmResp) : { configured: false, error: `HTTP ${r.status}` }))
    .catch(e => ({ configured: false, error: e instanceof Error ? e.message : String(e) }));
  return atfmReq;
};
function useAtfm() {
  const [d, setD] = useState<AtfmResp | null>(null);
  useEffect(() => { let on = true; loadAtfm().then(x => { if (on) setD(x); if (!x.configured) atfmReq = null; }); return () => { on = false; }; }, []);
  return d;
}

const toFt = (v: number, unit: 'ft' | 'm') => (unit === 'ft' ? v : Math.round(v * 3.28084));
const z = (ms: number | null | undefined) => (ms == null ? null : `${new Date(ms).toISOString().slice(11, 16).replace(':', '')}Z`);
const windText = (w: { dir: number | null; speed: number; gust: number | null; variable: boolean; calm: boolean } | null | undefined) =>
  !w ? '—' : w.calm ? 'CALM' : `${w.variable || w.dir == null ? 'VRB' : String(w.dir).padStart(3, '0')}${String(w.speed).padStart(2, '0')}${w.gust ? `G${w.gust}` : ''}KT`;
const range = (lo: number, hi: number, open = false, upper = false) => `${upper ? '≤' : ''}${lo === hi ? lo : `${lo}–${hi}`}${open ? '+' : ''}`;
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
type T = (k: string, p?: Record<string, string | number>) => string;

export function CapacityCheck({ icao, d, v, now, tz }: { icao: string; d: DemandAirport; v: AirportView | undefined; now: number; tz: string }) {
  const t = useT();
  const f = useFmt();
  const atfm = useAtfm();
  const tiers = useTiers();
  const lookup = useProgramLookup(icao, tiers?.update);
  const scopeError = !!(tiers?.updateError || tiers?.error) && ['CYUL', 'CYYZ'].includes(icao);
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const notam = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const data = atfm?.data ?? null;
  const ap = data?.airports[icao] ?? null;
  const rowId = prefs.capRow[icao] ?? null;
  const closures = useMemo(() => (notam?.notams ?? []).filter(n => n.locations.includes(icao) && n.relation === 'AD' && n.category === 'RWY_CLOSURE'), [notam, icao]);
  const hourStart = Math.floor(now / H) * H;
  const res: CheckResult | null = useMemo(() => {
    if (!data || !ap || !v || !tiers) return null;
    const apDb = getAirport(icao);
    const ends = (subject: string) => subject.replace(/^RWY\s+/, '').split('/');
    const rvr = v.rvr.filter(r => !v.arr.length || v.arr.includes(r.rwy)).map(r => toFt(r.min, r.unit));
    return runCheck({
      icao, data, now, hours: prefs.capHours, rowId,
      arr: v.arr, dep: v.dep, metar: v.metar, metarFresh: !v.metarStale, taf: v.taf,
      rvrFt: rvr.length ? Math.min(...rvr) : null,
      surfaceNow: rwy => condFor(v, rwy, v.condOverride).cond,
      hdg: rwy => findEnd(apDb, rwy)?.end.hdgTrue ?? null,
      recip: rwy => { const e = findEnd(apDb, rwy); return e?.runway.ends.map(x => x.id).find(id => id !== e.end.id) ?? null; },
      closed: (rwy, from, to) => closures.some(n => n.subjects.some(s => s.startsWith('RWY') && ends(s).some(e => e.replace(/^0/, '') === rwy.replace(/^0/, '')))
        && n.intervals.some(iv => Date.parse(iv.start) < to && (iv.end == null || Date.parse(iv.end) > from))),
      vigie: { contam: v.limits.contam, tail: v.limits.tail },
      demand: d, winter: prefs.capWinter, tiers: tiers.tiers[icao] ?? [],
      scopeUpdate: tiers.update, individualFor: lookup, scopeError,
    });
    // the check moves with the hour, not with every clock tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, ap, v, d, hourStart, prefs.capHours, prefs.capWinter, rowId, closures, tiers, icao, lookup, scopeError]);
  const scenarios = res?.assessment?.gdpByTier ?? [];
  const program = scenarios[0];
  const update = activeUpdate(tiers?.update, icao, program?.start ?? hourStart);
  const exemptions = useProgramExemptions(icao, update, program?.start ?? hourStart, program?.end ?? hourStart + H);
  const catLabel = (c: CatKey | null) => (c ? t(`cc.cat.${c}`) : '—');
  const payload = useMemo(() => (res && v ? checkPayload(icao, res, v, closures.map(n => n.text), publishedTiers(tiers?.tiers[icao] ?? [], icao, update), catLabel, update, scopeError) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [res, v, closures, tiers, icao, prefs.lang, update, scopeError]);

  if (!atfm || !tiers) return <p className="empty">{t('loading')}</p>;
  if (!atfm.configured || !data) return <p className="note warn">{t('cc.notConfigured')}{atfm.error ? ` (${atfm.error})` : ''}</p>;
  if (!ap) return <p className="note">{t('cc.noTable', { x: Object.keys(data.airports).sort().join(', ') })}</p>;
  if (!v) return <p className="note">{t('cc.notMonitored', { x: icao })}</p>;
  if (!res || !payload) return null;
  const hhmm = (ms: number) => (f.mode === 'utc' ? z(ms)! : f.time(new Date(ms).toISOString(), tz));
  return (
    <div className="cc">
      <div className="d-controls cc-controls">
        <label className="cc-cfg">
          <span>{t('cc.config')}</span>
          <select value={rowId ?? ''} data-cc-row onChange={e => { const next = { ...prefs.capRow }; if (e.target.value) next[icao] = e.target.value; else delete next[icao]; patch({ capRow: next }); }}>
            <option value="">{res.match.row ? t('cc.fromAtis', { x: rowLabel(res.match.row) }) : t('cc.fromWind')}</option>
            {ap.rows.map(r => <option key={r.id} value={r.id}>{rowLabel(r)}</option>)}
          </select>
        </label>
        <Seg label={t('cc.hours')} small value={prefs.capHours} onChange={x => patch({ capHours: x })} options={[3, 6, 9, 12].map(n => ({ v: n as 3 | 6 | 9 | 12, label: `${n} h` }))} />
      </div>
      <p className="cc-headline" data-cc-headline>{headline(res, t, hhmm, catLabel)}</p>
      {(program || scopeError || (update && !distanceTrial(update) && !tiers.tiers[icao]?.length)) && <ScopeNotice icao={icao} update={update} data={exemptions}
        capacity={!!program} applied={[...new Set(scenarios.flatMap(g => g.individual ?? []))]} error={scopeError} incomplete={!tiers.tiers[icao]?.length && !distanceTrial(update)} />}
      {update && icao === 'CYYZ' && <ScopeComparison rows={scenarios} update={update} />}
      <Briefing icao={icao} lang={prefs.lang} payload={payload} cacheKey={`${icao}|${prefs.lang}|${hourStart}|${rowId ?? 'auto'}|${prefs.capHours}|${prefs.capWinter}|${scopeError ? 'unavailable' : update?.id ?? ''}`} demo={prefs.demo} hhmm={hhmm} />
      <HourTable res={res} hhmm={hhmm} catLabel={catLabel} />
      <Disclosure summary={t('cc.about')}>
        <div className="small cc-about">
          <p>{t('cc.aboutText', { src: data.source })}</p>
          <p className="src-warn">{data.rateNote}</p>
          {[...ap.notes, ...(ap.vigieNotes ?? [])].map((n, i) => <p key={i}>{n}</p>)}
          <p>{t('cc.aboutAar')}</p>
          <p>{t('cc.aboutRwy')}</p>
          <p>{t('cc.aboutWx')}</p>
          <p>{t('cc.aboutDelay')}</p>
          <p>{t('cc.aboutClaude')}</p>
          <div className="cc-winter"><span>{t('cc.winter')}</span>
            <Seg label={t('cc.winter')} small value={prefs.capWinter} onChange={x => patch({ capWinter: x })} options={[{ v: 'auto', label: t('cc.auto') }, { v: 'on', label: t('cc.on') }, { v: 'off', label: t('cc.off') }]} />
          </div>
        </div>
      </Disclosure>
    </div>
  );
}

/** One to three plain sentences from Vigie's own reading (above the briefing, and alone when Claude is unavailable). */
function headline(res: CheckResult, t: T, hhmm: (ms: number) => string, catLabel: (c: CatKey | null) => string): string {
  const a = res.assessment;
  if (!a) return t('cc.h.noDemand');
  const parts: string[] = [];
  if (a.status === 'ok') parts.push(t('cc.h.ok', { n: res.hours.length }));
  else if (a.status === 'peaks') parts.push(t('cc.h.peaks', { max: a.noTmi.maxDelay }));
  else {
    const m = a.main!;
    parts.push(t(a.status === 'spike' ? 'cc.h.spike' : 'cc.h.sustained', { s: `${hhmm(m.from)}–${hhmm(m.to)}`, n: m.excess, d: t(`cc.deg.${a.degree}`) }));
    const others = a.periods.filter(p => p !== m).slice(0, 2);
    if (others.length) parts.push(t('cc.h.also', { x: others.map(p => `${hhmm(p.from)}–${hhmm(p.to)} (+${p.excess})`).join(', ') }));
    parts.push(m.maxDelay < 5 ? t('cc.h.holdNone')
      : a.holdingFits ? t('cc.h.holdOk', { max: m.maxDelay, t: m.clearsAt ? hhmm(m.clearsAt) : '—' })
      : t('cc.h.holdNo', { max: m.maxDelay, avg: m.avgDelay }) + (a.gdp ? ` ${t('cc.h.gdp', { x: a.gdp.scopeName, a: hhmm(a.gdp.start), b: hhmm(a.gdp.end), n: a.gdp.controlled, avg: Math.round(a.gdp.avgDelay ?? 0), max: a.gdp.maxDelay })}` : ''));
  }
  const ch = a.configChanges[0];
  if (ch) {
    const h = res.hours.find(x => x.start === ch.at);
    parts.push(ch.to ? t('cc.h.change', { t: hhmm(ch.at), a: ch.from ? rowShort(ch.from) : '—', b: rowShort(ch.to), why: t(`cc.why.${ch.why}`) })
      : t('cc.h.noConfig', { t: hhmm(ch.at), w: h?.wx.winds.map(windText).join(' / ') || '—' }));
  }
  const c = a.capped[0];
  if (c != null) { const h = res.hours[c]; parts.push(t('cc.h.capped', { t: hhmm(h.start), a: h.fsm ?? '—', r: h.config ? range(h.config.lo, h.config.hi) : '—', c: catLabel(h.config?.col ?? null) })); }
  else if (a.below.length) { const h = res.hours[a.below[0]]; parts.push(t('cc.h.below', { t: hhmm(h.start), a: h.fsm ?? '—', r: h.config ? range(h.config.lo, h.config.hi, h.config.open) : '—' })); }
  return parts.join(' ');
}

function HourTable({ res, hhmm, catLabel }: { res: CheckResult; hhmm: (ms: number) => string; catLabel: (c: CatKey | null) => string }) {
  const t = useT();
  return (
    <div className="scroll">
      <table className="xwtab cc-tab" data-cc-hours>
        <thead><tr>
          <th>{t('dc.hour')}</th><th>{t('cc.wx')}</th><th>{t('cc.wind')}</th><th>{t('cc.rwys')}</th>
          <th className="num">{t('cc.fsm')}</th><th className="num">{t('cc.manual')}</th><th className="num">{t('cc.plan')}</th>
          <th className="num">{t('dc.demand')}</th><th className="num">±</th>
        </tr></thead>
        <tbody>{res.hours.map(h => <HourRow key={h.start} h={h} res={res} hhmm={hhmm} catLabel={catLabel} />)}</tbody>
      </table>
    </div>
  );
}

function HourRow({ h, res, hhmm, catLabel }: { h: HourCheck; res: CheckResult; hhmm: (ms: number) => string; catLabel: (c: CatKey | null) => string }) {
  const t = useT();
  const worst = h.rwys.reduce<HourCheck['rwys'][number] | null>((w, c) => (c.cross != null && (!w || c.cross / c.limit > (w.cross ?? 0) / w.limit) ? c : w), null);
  const q = res.assessment?.noTmi.byHour.find(x => x.start === h.start);
  const over = h.plan != null && h.over > 0;
  return (
    <tr className={over ? 'over' : ''} data-cc-hour={new Date(h.start).toISOString().slice(11, 13)}>
      <td className="mono">{hhmm(h.start)}</td>
      <td>
        <span className={`cc-cat cc-${h.wx.cat ?? 'none'}`}>{catLabel(h.wx.cat)}</span>
        {h.wx.risk && <span className="small muted"> · {h.wx.risk.label}{h.wx.risk.cat ? ` ${catLabel(h.wx.risk.cat)}` : ''}</span>}
      </td>
      <td className="small"><span className="mono">{h.wx.winds.map(windText).join(' / ') || '—'}</span>
        {worst && <div className={worst.over || worst.tailOver ? 'src-warn' : 'muted'}>{t('cc.xw', { r: worst.rwy, x: worst.cross ?? '—', l: worst.limit, c: t(`cc.surf.${worst.cond}`) })}</div>}
      </td>
      <td className="small">
        {h.config
          ? <span className={h.changedFrom ? 'cc-changed' : ''}>{h.changedFrom ? '↻ ' : ''}{rowShort(h.config.row)}{h.config.row.dep !== h.config.row.arr && <span className="muted"> · {t('cc.dep', { x: h.config.row.dep })}</span>}</span>
          : <span className="src-warn">{t('cc.noConfig')}</span>}
        {h.changedFrom && <div className="small muted">{t('cc.changedFrom', { x: rowShort(h.changedFrom), why: t(`cc.why.${h.why}`) })}</div>}
        {h.blockedBy.length > 0 && !h.changedFrom && <div className="src-warn">{h.blockedBy.map(b => t(`cc.blk.${b}`)).join(', ')}</div>}
      </td>
      <td className="num">{h.fsm ?? '—'}</td>
      <td className="num muted">{h.config ? range(h.config.lo, h.config.hi, h.config.open, h.config.upper) : '—'}{h.config?.winter ? '*' : ''}</td>
      <td className="num"><b>{h.plan ?? '—'}</b>{h.planWhy === 'capped' && <div className="small src-warn">{t('cc.cappedShort')}</div>}</td>
      <td className="num"><b>{h.demand}</b><div className="small muted">{t('cc.firm', { n: h.firm })}</div></td>
      <td className={`num${over ? ' over' : ''}`}>{h.plan == null ? '—' : h.over > 0 ? `+${h.over}` : h.over}{q && q.max >= 5 && <div className="small muted">{q.max}′</div>}</td>
    </tr>
  );
}

// ---------------------------------------------------------------- Claude's briefing

interface Brief { text: string; model: string; at: string; sig: string; done: boolean }
const briefs = new Map<string, Brief>();
let claudeOff: string | null = null;

/** "## Title" lines as headings, "- " lines as bullets, the rest as paragraphs. */
export function BriefText({ text }: { text: string }) {
  const blocks: ReactElement[] = [];
  let list: string[] = [];
  const flush = () => { if (list.length) { blocks.push(<ul key={`u${blocks.length}`}>{list.map((x, i) => <li key={i}>{x}</li>)}</ul>); list = []; } };
  text.split('\n').forEach((line, i) => {
    const l = line.trim();
    if (!l) { flush(); return; }
    if (l.startsWith('## ')) { flush(); blocks.push(<h4 key={i}>{l.slice(3)}</h4>); return; }
    if (/^[-•] /.test(l)) { list.push(l.slice(2)); return; }
    flush();
    blocks.push(<p key={i}>{l}</p>);
  });
  flush();
  return <div className="cc-brief-text" data-cc-brief-text>{blocks}</div>;
}

function Briefing({ icao, lang, payload, cacheKey, demo, hhmm }: { icao: string; lang: 'en' | 'fr'; payload: ReturnType<typeof checkPayload>; cacheKey: string; demo: boolean; hhmm: (ms: number) => string }) {
  const t = useT();
  const body = useMemo(() => ({ ...payload, generatedAt: undefined }), [payload]);
  // ages tick every minute: they go to Claude but do not make a briefing out of date
  const sig = useMemo(() => hash(JSON.stringify({ ...body, metarAgeMin: undefined, atis: { ...body.atis, ageMin: undefined } })), [body]);
  const [brief, setBrief] = useState<Brief | null>(() => briefs.get(cacheKey) ?? null);
  const [st, setSt] = useState<{ loading: boolean; error?: string }>({ loading: false });
  const [copied, setCopied] = useState(false);
  const ctl = useRef<AbortController | null>(null);
  const bodyRef = useRef({ body, sig });
  bodyRef.current = { body, sig };
  const run = async (fresh: boolean) => {
    ctl.current?.abort();
    const ac = new AbortController();
    ctl.current = ac;
    setSt({ loading: true });
    const { body: check, sig: s } = bodyRef.current;
    try {
      const r = await fetch('/api/ocr?what=assess', { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ icao, lang, fresh, check }) });
      if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('text/plain') || !r.body) {
        const j = await r.json().catch(() => ({}));
        if (r.status === 501) claudeOff = j.error ?? `HTTP ${r.status}`;
        setSt({ loading: false, error: j.error ?? `HTTP ${r.status}` });
        return;
      }
      const b: Brief = { text: '', model: r.headers.get('x-vigie-model') ?? '', at: r.headers.get('x-vigie-at') ?? new Date().toISOString(), sig: s, done: false };
      setBrief({ ...b });
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        b.text += dec.decode(value, { stream: true });
        setBrief({ ...b });
      }
      b.done = true;
      briefs.set(cacheKey, b);
      setBrief({ ...b });
      setSt({ loading: false });
    } catch (e) {
      if (ac.signal.aborted) return;
      setSt({ loading: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  useEffect(() => {
    const have = briefs.get(cacheKey) ?? null;
    setBrief(have);
    setSt({ loading: false });
    if (!have && !demo && !claudeOff) run(false);
    return () => ctl.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, demo]);
  const stale = brief?.done && brief.sig !== sig;
  const copyText = brief?.text.replace(/^## /gm, '') ?? '';
  return (
    <section className="cc-brief" data-cc-brief aria-busy={st.loading}>
      <div className="raw-h">
        <h4>{t('cc.brief')}</h4>
        <span className="cc-brief-actions">
          {brief?.done && <button className="btn btn-sm" data-cc-copy onClick={() => navigator.clipboard?.writeText(copyText).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}><Icon.copy />{copied ? t('gdp.copied') : t('cc.copy')}</button>}
          <button className={`btn btn-sm${st.loading ? ' spin' : ''}`} data-cc-ask disabled={st.loading} onClick={() => run(Boolean(brief))}><Icon.refresh />{brief ? t('cc.regenerate') : t('cc.generate')}</button>
        </span>
      </div>
      {st.loading && !brief?.text && <p className="small muted cc-thinking">{t('cc.thinking')}</p>}
      {!st.loading && !brief && !st.error && (demo ? <p className="small muted">{t('cc.demoNoAuto')}</p> : claudeOff ? <p className="small muted">{claudeOff}</p> : null)}
      {st.error && <p className="note warn" role="alert">{st.error}</p>}
      {brief?.text && <BriefText text={brief.text} />}
      {brief?.done && (
        <p className="small muted cc-brief-foot">
          {t('cc.by', { m: brief.model, t: hhmm(Date.parse(brief.at)) })}
          {stale && <span className="src-warn"> · {t('cc.stale')}</span>}
        </p>
      )}
    </section>
  );
}

/** What goes to Claude: the live data used and the check, compact (no manual text: the server adds it). */
export function checkPayload(icao: string, res: CheckResult, v: AirportView, closures: string[], tiers: Array<{ name: string; scope: string }>, catLabel: (c: CatKey | null) => string, update?: GdpUpdate, scopeError = false) {
  const a = res.assessment;
  const program = a?.gdpByTier[0];
  return {
    airport: icao, generatedAt: new Date().toISOString() as string | undefined,
    atis: { arrival: v.arr, departure: v.dep, ageMin: v.atisAge, stale: v.atisStale, cat23Reported: v.atis?.cat23.reported ?? false, text: v.atis?.raw?.slice(0, 700) ?? null },
    metar: v.metar?.raw ?? null, metarAgeMin: v.metarAge, taf: v.taf?.raw ?? null,
    rvr: v.rvr.map(r => r.raw), rsc: v.rsc.map(r => ({ rwy: r.rwy, codes: r.codes })), runwayClosureNotams: closures.slice(0, 8).map(s => s.slice(0, 240)),
    tiers: update ? tiers.map(({ name }) => ({ name })) : tiers,
    configNow: { row: res.start.row ? rowLabel(res.start.row) : null, from: res.start.why, exactAtisMatch: res.match.exact, sameRunwaysAlso: res.match.alternates.map(rowLabel) },
    hours: res.hours.map(h => ({
      hour: z(h.start),
      weather: { from: h.wx.source, category: catLabel(h.wx.cat), risk: h.wx.risk ? `${h.wx.risk.label}${h.wx.risk.cat ? ` ${catLabel(h.wx.risk.cat)}` : ''}${h.wx.risk.wx.length ? ` ${h.wx.risk.wx.join(' ')}` : ''}` : null, wind: h.wx.winds.map(windText), wx: h.wx.wx, winterStorm: h.winter, adverse: h.adverse },
      config: h.config ? rowLabel(h.config.row) : null, why: h.why, changedFrom: h.changedFrom ? rowLabel(h.changedFrom) : null, blockedBy: h.blockedBy,
      runways: h.rwys.map(c => ({ rwy: c.rwy, surface: c.cond, crosswind: c.cross, xwLimit: c.limit, tailwind: c.tail, tailLimit: c.tailLimit, over: c.over || c.tailOver, tempoOver: c.risk, closed: c.closed })),
      manual: h.config ? { range: range(h.config.lo, h.config.hi, h.config.open, h.config.upper), column: catLabel(h.config.col), fallbackFromVisual: h.config.fallback, winterStorm: h.config.winter?.label ?? null } : null,
      fsmAar: h.fsm, planAar: h.plan, planNote: h.planWhy, fsmBelowManual: h.belowManual,
      demand: { total: h.demand, airborneOrLanded: h.firm, notDeparted: h.ground, quarters: h.quarters }, overPlan: h.plan != null ? h.over : null,
      noTmiDelay: a?.noTmi.byHour.find(x => x.start === h.start) ?? null,
    })),
    noTmi: a ? { maxDelay: a.noTmi.maxDelay, avgDelayOfDelayed: a.noTmi.avgDelay, delayedFlights: a.noTmi.delayed, queue: a.noTmi.queueFrom ? `${z(a.noTmi.queueFrom)}–${z(a.noTmi.queueTo)}` : null, unserved: a.noTmi.unserved, airborneOnlyMaxDelay: a.airborneOnly.maxDelay } : null,
    scopeReview: scopeError ? { unavailable: true } : !update ? undefined : icao === 'CYYZ'
      ? { targetAverageMinutes: update.target, firstInRange: a?.gdp?.scopeName ?? null, scenarioOnly: true }
      : { tier1ManualAddition: update.extra, distanceTrial: distanceTrial(update), northOf: distanceTrial(update) ? update.ul.north : undefined, standingTableMissing: !tiers.length },
    gdpEstimate: a && program ? { window: `${z(program.start)}–${z(program.end)}`, ratesByHour: program.rates, tier: a.gdp?.scopeName ?? null,
      byTier: a.gdpByTier.map(g => ({ tier: g.scopeName, scope: update ? undefined : g.scope, controlled: g.controlled,
        avgDelay: g.incomplete ? null : g.avgDelay, maxDelay: g.incomplete ? null : g.maxDelay, individualExempt: g.individual?.length ?? 0,
        airborneExempt: g.airborneExempt, landingAfterWindow: g.spill })) } : null,
    excessPeriods: a ? a.periods.map(p => ({ window: `${z(p.from)}–${z(p.to)}`, excessFlights: p.excess, hoursWithRealExcess: p.significant, noTmiMaxDelay: p.maxDelay, noTmiAvgDelay: p.avgDelay, delayedFlights: p.delayed, queueClearsAt: z(p.clearsAt), clearsWithinData: p.cleared, main: p === a.main })) : [],
    vigieReading: a ? { status: a.status, demandOverCapacity: a.degree, mainPeriod: a.main ? `${z(a.main.from)}–${z(a.main.to)}` : null, excessFlightsMain: a.excess, excessFlightsAll: a.totalExcess, longestExcessMin: a.longestMin, recovers: a.recovers, holdingWithinManualRange: a.holdingFits, apreqCriteriaMet: a.apreqFits, constraintMin: a.constraintMin, advisoryRequired: a.advisory } : null,
  };
}
