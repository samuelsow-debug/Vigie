// Capacity check (Demand & capacity → fourth tab): FAA AADC demand against the ATFM Policy Manual's arrival rates,
// hour by hour, with the weather category, crosswind criteria, closures and surface condition, the airborne-holding
// model and the manual's TMI triggers; the TMI decision-making text ready to copy; and, on request, a written
// assessment by Claude. The manual's tables come from the server (sealed, behind the passcode).
import { useEffect, useMemo, useState } from 'react';
import type { DemandAirport } from '../../shared/aadc';
import { cellText, decisionText, runCheck, type AtfmData, type CatKey, type CheckResult, type DecisionLabels, type HourCheck, type RateUse, type Tmi } from '../../shared/capacity';
import type { NotamFeed } from '../api';
import { findEnd, getAirport } from '../airports';
import { condFor, type AirportView } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { Disclosure, Icon, Seg, useFmt } from '../ui';
import { useTiers } from './GdpModel';

const H = 3600_000;
const hrs = (min: number) => Math.round((min / 60) * 10) / 10;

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
const windText = (w: { dir: number | null; speed: number; gust: number | null; variable: boolean; calm: boolean } | null | undefined) =>
  !w ? '—' : w.calm ? 'CALM' : `${w.variable || w.dir == null ? 'VRB' : String(w.dir).padStart(3, '0')}${String(w.speed).padStart(2, '0')}${w.gust ? `G${w.gust}` : ''}KT`;
const rateText = (u: RateUse | null) => (!u || u.lo == null ? '—' : `${u.upper ? '≤' : ''}${u.lo === u.hi ? u.lo : `${u.lo}–${u.hi}`}`);

export function CapacityCheck({ icao, d, v, now, tz }: { icao: string; d: DemandAirport; v: AirportView | undefined; now: number; tz: string }) {
  const t = useT();
  const f = useFmt();
  const atfm = useAtfm();
  const tiers = useTiers();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const notam = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const [copied, setCopied] = useState(false);
  const data = atfm?.data ?? null;
  const ap = data?.airports[icao] ?? null;
  const rowId = prefs.capRow[icao] ?? null;
  const closures = useMemo(() => (notam?.notams ?? []).filter(n => n.locations.includes(icao) && n.relation === 'AD' && n.category === 'RWY_CLOSURE'), [notam, icao]);
  const res: CheckResult | null = useMemo(() => {
    if (!data || !ap || !v) return null;
    const apDb = getAirport(icao);
    const ends = (subject: string) => (subject.replace(/^RWY\s+/, '').split('/'));
    const rvr = v.rvr.filter(r => !v.arr.length || v.arr.includes(r.rwy)).map(r => toFt(r.min, r.unit));
    return runCheck({
      icao, data, now, hours: prefs.capHours, rowId,
      arr: v.arr, dep: v.dep, metar: v.metar, metarFresh: !v.metarStale, taf: v.taf,
      rvrFt: rvr.length ? Math.min(...rvr) : null,
      surfaceNow: rwy => condFor(v, rwy, v.condOverride).cond,
      hdg: rwy => findEnd(apDb, rwy)?.end.hdgTrue ?? null,
      closed: (rwy, from, to) => closures.some(n => n.subjects.some(s => s.startsWith('RWY') && ends(s).some(e => e.replace(/^0/, '') === rwy.replace(/^0/, '')))
        && n.intervals.some(iv => Date.parse(iv.start) < to && (iv.end == null || Date.parse(iv.end) > from))),
      vigie: { contam: v.limits.contam, tail: v.limits.tail },
      demand: d, winter: prefs.capWinter, tiers: tiers?.tiers[icao] ?? [],
    });
  }, [data, ap, v, d, now, prefs.capHours, prefs.capWinter, rowId, closures, tiers, icao]);

  if (!atfm) return <p className="empty">{t('loading')}</p>;
  if (!atfm.configured || !data) return <p className="note warn">{t('cc.notConfigured')}{atfm.error ? ` (${atfm.error})` : ''}</p>;
  if (!ap) return <p className="note">{t('cc.noTable', { x: Object.keys(data.airports).sort().join(', ') })}</p>;
  if (!v) return <p className="note">{t('cc.notMonitored', { x: icao })}</p>;
  if (!res) return null;
  const a = res.assessment;
  const hhmm = (ms: number) => (f.mode === 'utc' ? `${new Date(ms).toISOString().slice(11, 16).replace(':', '')}Z` : f.time(new Date(ms).toISOString(), tz));
  const catLabel = (c: CatKey | null) => (c ? t(`cc.cat.${c}`) : '—');
  const L: DecisionLabels = {
    fields: (prefs.lang === 'fr' && data.decisionFieldsFr?.length ? data.decisionFieldsFr : data.decisionFields).map(x => x.replace(/:.*$/, '')),
    yes: t('cc.yes'), no: t('cc.no'), marginally: t('cc.marginally'), continuously: t('cc.continuously'),
    tmi: x => t(`cc.tmi.${x}`), option: o => t(`cc.opt.${o}`), revision: r => t(`cc.rev.${r}`), cat: catLabel,
    time: ms => `${new Date(ms).toISOString().slice(11, 16).replace(':', '')}Z`, date: ms => new Date(ms).toISOString().slice(0, 10),
    none: t('cc.none'), hold: (m, x, y) => t('cc.holdTiming', { m, a: x, b: y }), rateList: s => s,
  };
  const text = decisionText(icao, res, L);
  const R = data.rules;
  const rowLabel = (id: string) => { const r = ap.rows.find(x => x.id === id); return r ? `${r.arr} → ${r.dep}` : id; };
  return (
    <div className="cc">
      <div className="d-controls cc-controls">
        <label className="cc-cfg">
          <span>{t('cc.config')}</span>
          <select value={rowId ?? ''} data-cc-row onChange={e => { const next = { ...prefs.capRow }; if (e.target.value) next[icao] = e.target.value; else delete next[icao]; patch({ capRow: next }); }}>
            <option value="">{res.match.row ? t('cc.fromAtis', { x: rowLabel(res.match.row.id) }) : t('cc.noAtis')}</option>
            {ap.rows.map(r => <option key={r.id} value={r.id}>{rowLabel(r.id)}</option>)}
          </select>
        </label>
        <Seg label={t('cc.hours')} small value={prefs.capHours} onChange={x => patch({ capHours: x })} options={[3, 6, 9, 12].map(n => ({ v: n as 3 | 6 | 9 | 12, label: `${n} h` }))} />
        <span className="small muted">{t('cc.winter')}</span>
        <Seg label={t('cc.winter')} small value={prefs.capWinter} onChange={x => patch({ capWinter: x })} options={[{ v: 'auto', label: t('cc.auto') }, { v: 'on', label: t('cc.on') }, { v: 'off', label: t('cc.off') }]} />
      </div>
      <p className="small muted cc-atis">
        {t('cc.atis', { a: v.arr.join(' ') || '—', d: v.dep.join(' ') || '—' })}
        {!res.manual && res.match.row && <> · {res.match.exact ? t('cc.exact') : <span className="src-warn">{t('cc.nearest')}</span>}</>}
        {!res.manual && res.match.alternates.length > 0 && <> · {t('cc.alternates', { x: res.match.alternates.map(r => rowLabel(r.id)).join(' · ') })}</>}
        {res.manual && <> · {t('cc.manualRow')}</>}
        {!res.row && <> · <span className="src-warn">{t('cc.bestUsed')}</span></>}
      </p>
      {a && <Verdict res={res} R={R} hhmm={hhmm} />}
      <div className="scroll">
        <table className="xwtab cc-tab" data-cc-hours>
          <thead><tr>
            <th>{t('dc.hour')}</th><th>{t('cc.wx')}</th><th>{t('cc.wind')}</th><th className="num">{t('cc.rate')}</th><th className="num">FAA</th>
            <th className="num">{t('dc.demand')}</th><th className="num">Δ</th><th className="num">{t('cc.hold')}</th>
          </tr></thead>
          <tbody>{res.hours.map(h => <HourRow key={h.start} h={h} res={res} hhmm={hhmm} catLabel={catLabel} />)}</tbody>
        </table>
      </div>
      <div className="cc-dm">
        <div className="raw-h">
          <h4>{t('cc.decision')}</h4>
          <button className="btn btn-sm" data-cc-copy onClick={() => navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}><Icon.copy />{copied ? t('gdp.copied') : t('ge.copy')}</button>
        </div>
        <pre className="cc-pre" data-cc-decision>{text}</pre>
        <p className="small muted">{t('cc.decisionHint')}</p>
      </div>
      <AskClaude icao={icao} res={res} v={v} closures={closures.map(n => n.text)} lang={prefs.lang} hhmm={hhmm} />
      <Disclosure summary={t('cc.about')}>
        <div className="small">
          <p>{t('cc.aboutText', { src: data.source, ref: data.refs.aar ?? '' })}</p>
          <p className="src-warn">{data.rateNote}</p>
          {[...ap.notes, ...(ap.vigieNotes ?? [])].map((n, i) => <p key={i}>{n}</p>)}
          <p>{t('cc.aboutWx')}</p>
          <p>{t('cc.aboutXw', { ref: data.refs.xw ?? '' })}</p>
          <p>{t('cc.aboutModel')}</p>
          <p>{t('cc.aboutRules', { odm: data.refs.odm ?? '', apreq: data.refs.apreq ?? '', gs: data.refs.gs ?? '', matrix: data.refs.matrix ?? '' })}</p>
          <p>{t('cc.aboutData')}</p>
        </div>
      </Disclosure>
    </div>
  );
}

function Verdict({ res, R, hhmm }: { res: CheckResult; R: AtfmData['rules']; hhmm: (ms: number) => string }) {
  const t = useT();
  const a = res.assessment!;
  const tone = a.tmi === 'none' || a.tmi === 'absorbed' ? 'ok' : a.tmi === 'holding' || a.tmi === 'apreq' ? 'warn' : 'bad';
  const span = a.span ? `${hhmm(a.span.from)}–${hhmm(a.span.to)}` : '';
  const m = a.model;
  return (
    <div className={`cc-verdict tone-${tone}`} data-cc-verdict={a.tmi} role="status">
      <div className="cc-v-head">
        <b>{t(`cc.v.${a.tmi}`)}</b>
        {a.demandGtCap !== 'no' && <span className={`tag ${a.demandGtCap === 'continuously' ? 'tag-crit' : 'tag-warn'}`}>{t('cc.dgc', { x: t(`cc.${a.demandGtCap}`) })}</span>}
        {a.advisory && <span className="tag tag-warn">{t('cc.advisory')}</span>}
        {a.hotline && <span className="tag tag-crit">{t('cc.hotline')}</span>}
      </div>
      <ul className="cc-v-list">
        {a.span && <li>{t('cc.excess', { s: span, n: a.excess, h: a.excessMin / 60 })}{a.continuous ? ` ${t('cc.overTop')}` : ''}</li>}
        {(m.maxDelay > 0 || a.span) && (
          <li>{t('cc.holding', { max: m.maxDelay, avg: m.avgDelay, n: m.delayed })}
            {a.modelHi && a.modelHi.maxDelay !== m.maxDelay ? ` ${t('cc.holdingHi', { max: a.modelHi.maxDelay })}` : ''}
            {m.clearsAt != null && m.maxDelay > 0 ? ` ${t('cc.clears', { t: hhmm(m.clearsAt) })}` : ''}
            {m.unserved > 0 ? ` ${t('cc.unserved', { n: m.unserved })}` : ''}
          </li>
        )}
        {a.span && <li>{a.sustained ? t('cc.sustained', { n: R.sustainedMin }) : a.recovers ? t('cc.recovers') : t('cc.noRecovery')}</li>}
        {a.span && <li>{a.apreqFits ? t('cc.apreqYes', { d: R.apreqMaxDelayMin, h: hrs(R.apreqMaxConstraintMin) }) : t('cc.apreqNo', { d: R.apreqMaxDelayMin, h: hrs(R.apreqMaxConstraintMin), c: a.constraintMin ?? '—' })}</li>}
        {(m.maxDelay > 0) && <li>{t('cc.holdBand', { a: R.holdMin, b: R.holdMax })}</li>}
        {a.gs.indicated && <li className="src-warn"><b>{t('cc.gsIndicated')}</b> {a.gs.reasons.filter(r => r !== 'adverse').map(r => t(`cc.gs.${r}`, { max: a.airborneOnly.maxDelay, b: R.holdMax })).join(' ')} {t('cc.gsThen')}</li>}
        {a.gs.possible && <li className="src-warn">{t('cc.gsPossible')}</li>}
        {a.configChange && <li>{t('cc.configChange')}</li>}
        {a.tier && a.span && <li>{a.tier.ground >= a.tierNeed ? t('cc.tier', { x: a.tier.name, n: a.tier.ground, need: a.tierNeed }) : t('cc.tierShort', { x: a.tier.name, n: a.tier.ground, need: a.tierNeed })}</li>}
        {a.tmi !== 'none' && <li className="muted">{t('cc.least')}</li>}
      </ul>
    </div>
  );
}

function HourRow({ h, res, hhmm, catLabel }: { h: HourCheck; res: CheckResult; hhmm: (ms: number) => string; catLabel: (c: CatKey | null) => string }) {
  const t = useT();
  const m = res.assessment?.model.byHour.find(x => x.start === h.start);
  const worst = h.rwys.reduce<HourCheck['rwys'][number] | null>((w, c) => (c.cross != null && (!w || (c.cross / c.limit) > ((w.cross ?? 0) / w.limit)) ? c : w), null);
  const blockedTxt = h.blocked.map(b => t(`cc.blk.${b}`)).join(', ');
  const usingAlt = h.plan && res.row && h.plan.row.id !== res.row.id;
  return (
    <tr className={h.over > 0 || (!h.plan && h.demand > 0) ? 'over' : ''} data-cc-hour={new Date(h.start).toISOString().slice(11, 13)}>
      <td className="mono">{hhmm(h.start)}</td>
      <td>
        <span className={`cc-cat cc-${h.wx.cat ?? 'none'}`}>{catLabel(h.wx.cat)}</span>
        <span className="small muted"> {h.wx.source === 'none' ? t('cc.noWx') : h.wx.source.toUpperCase()}</span>
        {h.wx.risk && <div className="small src-warn">{h.wx.risk.label}{h.wx.risk.cat ? ` ${catLabel(h.wx.risk.cat)}` : ''}{h.wx.risk.wx.length ? ` ${h.wx.risk.wx.join(' ')}` : ''}</div>}
        {(h.winter || h.adverse) && <div className="small">{h.winter && <span className="tag tag-warn">{t('cc.winterTag')}</span>}{h.adverse && <span className="tag tag-crit">{t('cc.adverseTag')}</span>}</div>}
      </td>
      <td className="small">
        <span className="mono">{h.wx.winds.map(windText).join(' / ') || '—'}</span>
        {worst && <div className={worst.over ? 'src-warn' : 'muted'}>{t('cc.xw', { r: worst.rwy, x: worst.cross ?? '—', l: worst.limit, c: t(`cc.surf.${worst.cond}`) })}{worst.risk ? ` · ${t('cc.xwRisk')}` : ''}</div>}
        {h.rwys.some(c => c.tailOver) && <div className="src-warn">{t('cc.tail', { r: h.rwys.filter(c => c.tailOver).map(c => c.rwy).join(' ') })}</div>}
      </td>
      <td className="num">
        <b>{rateText(h.plan)}</b>
        {h.plan && <div className="small muted">{h.plan.fallback ? t('cc.fallback') : catLabel(h.plan.col)}{h.plan.winter ? ` · ${t('cc.winterTag')}` : ''}</div>}
        {h.blocked.length > 0 && <div className="small src-warn">{blockedTxt}{usingAlt ? ` → ${h.plan!.row.arr}` : ''}</div>}
        {h.plan && (h.plan.cell.star || h.plan.cell.plus || h.plan.cell.loading) && <div className="small muted">{cellText(h.plan.cell)}</div>}
      </td>
      <td className="num muted">{h.faa ?? '—'}</td>
      <td className="num"><b>{h.demand}</b>{h.airborne > 0 && <div className="small muted">{t('cc.air', { n: h.airborne })}</div>}</td>
      <td className={`num${h.over > 0 ? ' over' : ''}`}>{h.plan ? (h.over > 0 ? `+${h.over}` : h.over) : h.demand > 0 ? `+${h.demand}` : '—'}</td>
      <td className="num">{m && m.max > 0 ? <>{m.max}′<div className="small muted">{t('cc.avg', { n: m.avg })}</div></> : '—'}</td>
    </tr>
  );
}

function AskClaude({ icao, res, v, closures, lang, hhmm }: { icao: string; res: CheckResult; v: AirportView; closures: string[]; lang: 'en' | 'fr'; hhmm: (ms: number) => string }) {
  const t = useT();
  const [st, setSt] = useState<{ loading: boolean; text?: string; error?: string; model?: string; at?: string; key?: string }>({ loading: false });
  const key = `${icao}|${res.row?.id ?? ''}|${res.hours[0]?.start ?? ''}`;
  const ask = async () => {
    setSt({ loading: true });
    try {
      const r = await fetch('/api/ocr?what=assess', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ icao, lang, check: checkPayload(icao, res, v, closures) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.text) setSt({ loading: false, error: j.error ?? `HTTP ${r.status}` });
      else setSt({ loading: false, text: j.text, model: j.model, at: j.at, key });
    } catch (e) { setSt({ loading: false, error: e instanceof Error ? e.message : String(e) }); }
  };
  return (
    <div className="cc-claude" data-cc-claude>
      <div className="raw-h">
        <h4>{t('cc.claude')}</h4>
        <button className={`btn btn-sm${st.loading ? ' spin' : ''}`} onClick={ask} disabled={st.loading} data-cc-ask><Icon.refresh />{st.loading ? t('cc.asking') : st.text ? t('cc.askAgain') : t('cc.ask')}</button>
      </div>
      <p className="small muted">{t('cc.claudeHint')}</p>
      {st.error && <p className="note warn" role="alert">{st.error}</p>}
      {st.text && (
        <>
          {st.key !== key && <p className="small src-warn">{t('cc.claudeOld')}</p>}
          <div className="cc-claude-text" data-cc-claude-text>{st.text}</div>
          <p className="small muted">{t('cc.claudeBy', { m: st.model ?? '', t: st.at ? hhmm(Date.parse(st.at)) : '' })}</p>
        </>
      )}
    </div>
  );
}

/** What the browser sends to Claude: the live data used and the check (no manual text: the server adds it). */
export function checkPayload(icao: string, res: CheckResult, v: AirportView, closures: string[]) {
  const a = res.assessment;
  const z = (ms: number | null | undefined) => (ms == null ? null : `${new Date(ms).toISOString().slice(11, 16).replace(':', '')}Z`);
  const rate = (u: RateUse | null) => (u ? { config: `${u.row.arr} → ${u.row.dep}`, column: u.col, fallbackFromVisual: u.fallback, cell: u.cell.raw, lo: u.lo, hi: u.hi, upperBoundOnly: u.upper, winterStorm: u.winter?.label ?? null } : null);
  return {
    airport: icao, generatedAt: new Date().toISOString(),
    atis: { arrival: v.arr, departure: v.dep, ageMin: v.atisAge, stale: v.atisStale, cat23Reported: v.atis?.cat23.reported ?? false, text: v.atis?.raw?.slice(0, 900) ?? null },
    metar: v.metar?.raw ?? null, metarAgeMin: v.metarAge, metarStale: v.metarStale, taf: v.taf?.raw ?? null,
    rvr: v.rvr.map(r => r.raw), rsc: v.rsc.map(r => ({ rwy: r.rwy, codes: r.codes })), runwayClosureNotams: closures.slice(0, 8).map(s => s.slice(0, 300)),
    configuration: { row: res.row ? `${res.row.arr} → ${res.row.dep} (${res.row.kind})` : null, matchedFromAtis: !res.manual, exact: res.match.exact, sameRunwaysAlso: res.match.alternates.map(r => `${r.arr} → ${r.dep}`) },
    hours: res.hours.map(h => ({
      hour: z(h.start), weatherFrom: h.wx.source, category: h.wx.cat, risk: h.wx.risk ? { group: h.wx.risk.label, category: h.wx.risk.cat, wx: h.wx.risk.wx } : null,
      wind: h.wx.winds.map(windText), wx: h.wx.wx, winterStorm: h.winter, adverse: h.adverse,
      runways: h.rwys.map(c => ({ rwy: c.rwy, surface: c.cond, crosswind: c.cross, limit: c.limit, over: c.over, tailwind: c.tail, tailOver: c.tailOver, tempoOver: c.risk, closed: c.closed })),
      selectedBlocked: h.blocked, selectedRate: rate(h.sel), rateUsed: rate(h.plan), bestUsable: rate(h.best),
      faaAar: h.faa, demand: h.demand, airborneOrLanded: h.airborne, overRate: h.over,
      holding: a?.model.byHour.find(x => x.start === h.start) ?? null,
    })),
    holdingModel: a ? { maxDelayMin: a.model.maxDelay, avgDelayOfDelayedMin: a.model.avgDelay, delayedFlights: a.model.delayed, queueFrom: z(a.model.queueFrom), queueTo: z(a.model.queueTo), clearsAt: z(a.model.clearsAt), unserved: a.model.unserved, maxDelayAtTopOfRange: a.modelHi?.maxDelay ?? null, airborneOnlyMaxDelay: a.airborneOnly.maxDelay } : null,
    vigieAssessment: a ? { tmi: a.tmi, demandGtCapacity: a.demandGtCap, excessHours: a.overHours.map(i => z(res.hours[i].start)), excessFlights: a.excess, longestExcessMin: a.excessMin, sustained: a.sustained, continuous: a.continuous, recovers: a.recovers, constraintMin: a.constraintMin, apreqFits: a.apreqFits, groundStop: a.gs, advisoryRequired: a.advisory, hotlineSuggested: a.hotline, revisionProbability: a.revision, tier: a.tier, configChangeNeeded: a.configChange, options: a.options } : null,
  };
}

export type { Tmi };
