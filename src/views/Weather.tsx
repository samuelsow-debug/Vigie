import { WindReading, WindTrack } from '../components/WindReading';
import { ModelForecast } from './ModelForecast';
// Airport weather: decoded list + selected-airport detail.
// Detail = Current observations | TAF forecast (time slider, elements in force at the chosen time, decoded wind,
// weather, cloud bases, visibility and ceiling). The original message is always on the same screen.
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { CAT_ORDER } from '../../shared/flightcat';
import { overlaysAt, prevailingAt } from '../../shared/taf';
import type { CatResult, CloudLayer, Conditions, Taf, TafGroup, Token, Wind } from '../../shared/types';
import { hasTailwind, maxCross, runwayWind } from '../../shared/wind';
import { rvrText } from '../../shared/rvr';
import { allEnds, findEnd } from '../airports';
import { ceilingText, condSummary, coverName, feet, isCeilingLayer, metresAfter, oktas, tafNext, visShort, visText, windLong, windShort, wxText } from '../decode';
import { AirportFocusButton } from '../components/AirportFocusButton';
import { CloudProfile } from '../components/CloudProfile';
import { FieldPanel, CurrentWind } from '../components/FieldPanel';
import { useAeroViewReports } from '../components/FieldData';
import { roseEnd, weatherWind, type WindAtEnd, type WindObservation } from '../weatherWind';
import { fieldAirports } from '../../shared/aeroStations';
import { TmiBadge } from '../components/Tmi';
import { assessWinds, useNow, type AirportView } from '../derive';
import { useT } from '../i18n';
import { HUBS, useLive, usePersist, type Lang } from '../store';
import { useShift } from '../shift/Provider';
import { Confidence } from '../shift/Confidence';
import './weatherUx.css';
import { CatBadge, Disclosure, Fresh, Icon, Kv, Panel, Seg, SourceTag, useFmt } from '../ui';
import { CrosswindDetail, RunwayWindDiagram, XwSummary } from '../components/Wind';
import { WxDiscussion } from './WxDiscussion';
import { RecChip, RwyRec } from './RwyRec';
import { recommendNow } from '../rwyRec';

const HOUR = 3600_000;

// ---------------------------------------------------------------- raw message with category-driving tokens highlighted
function HighlightedRaw({ raw, tokens }: { raw: string; tokens: Token[] }) {
  const parts: Array<{ text: string; tok?: Token }> = [];
  let pos = 0;
  for (const tk of [...tokens].sort((a, b) => a.start - b.start)) {
    if (tk.start < pos) continue;
    if (tk.start > pos) parts.push({ text: raw.slice(pos, tk.start) });
    parts.push({ text: raw.slice(tk.start, tk.end), tok: tk });
    pos = tk.end;
  }
  if (pos < raw.length) parts.push({ text: raw.slice(pos) });
  return (
    <code className="hl">
      {parts.map((p, i) => p.tok ? (
        <span key={i} className={`tk tk-${p.tok.kind}${p.tok.drives ? ` drv cat-${p.tok.drives}` : ''}`} title={p.tok.drives ? `sets ${p.tok.drives}` : undefined}>{p.text}</span>
      ) : <span key={i}>{p.text}</span>)}
    </code>
  );
}

/** Highlight TAF group tokens that drive that group's category. */
function tafGroupTokens(g: TafGroup): Token[] {
  const c = g.cat;
  if (!c.cat || c.cat === 'VFR') return g.tokens;
  return g.tokens.map(tk => {
    if (c.drivers.includes('vis') && tk.kind === 'vis' && g.stated.vis) return { ...tk, drives: c.cat! };
    if (c.drivers.includes('ceiling') && tk.kind === 'cloud' && g.cond.ceilingFt != null && /^(BKN|OVC|VV)/.test(tk.text)) {
      const base = Number(tk.text.replace(/^\D+/, '').slice(0, 3)) * 100;
      if (base === g.cond.ceilingFt) return { ...tk, drives: c.cat! };
    }
    return tk;
  });
}

type WxAirport = AirportView & ReturnType<typeof weatherWind>;
function xwFor(v: AirportView, wind: Wind | null, atEnd?: WindAtEnd) {
  const ends = v.inUse.length ? v.inUse.map(r => ({ id: r, f: findEnd(v.ap, r) })) : allEnds(v.ap).map(e => ({ id: e.end.id, f: e }));
  const winds = ends.map(e => runwayWind(atEnd ? atEnd(e.id).wind : wind, e.id, e.f?.end.hdgTrue ?? null));
  const assess = assessWinds(winds, v, v.limits, v.condOverride);
  return { winds, worst: maxCross(winds.filter(w => w.uncertainty !== 'no-geometry' && w.uncertainty !== 'missing')), tail: winds.filter(hasTailwind), assess, status: v.windsInUse ? assess.status : 'unknown' };
}

// Keep the live wind calculations local to Airport weather. A sensor never
// replaces the METAR record, changes flight category or enters the TAF.
function useWeatherAirports(views: AirportView[]): WxAirport[] {
  const reports = useAeroViewReports();
  const now = Date.now();
  return views.map(v => {
    const obs = weatherWind(v.ap, reports?.[v.icao] ?? null, now, v.metar);
    if (!obs.hasSensors) return { ...v, ...obs };
    const scope = v.atisStale ? { ...v, inUse: [], windsInUse: false } : v;
    const xw = xwFor(scope, null, obs.atEnd);
    return { ...scope, ...obs, winds: xw.winds, worstXw: xw.worst, assess: xw.assess,
      tail: xw.tail, windStatus: xw.status };
  });
}

const observedForPick = (v: WxAirport) => v.hasSensors
  ? (id: string) => v.atEnd(id).wind : v.metar?.wind ?? null;

// ---------------------------------------------------------------- list card
/** Prevailing category only; conditional groups retain their explicit labels below. */
function ForecastStrip({ v }: { v: AirportView }) {
  const f = useFmt();
  const t = useT();
  const now = useNow();
  const start = Math.floor(now / 3600000) * 3600000;
  return <span className="wx-strip" title={t('v2.trend')}>
    {Array.from({ length: 6 }, (_, i) => {
      const at = Math.max(now, start + i * 3600000);
      const seg = v.taf?.prevailing.find(s => Date.parse(s.from) <= at && at < Date.parse(s.to));
      const cat = seg?.cat.cat;
      return <span className={cat ? `tc-${cat}` : 'muted'} key={i}>
        <span>{f.time(new Date(at).toISOString(), v.tz)}</span>
        <b>{cat || '—'}{seg?.transition || seg?.cat.partial ? '?' : ''}</b>
      </span>;
    })}
  </span>;
}

function WxCard({ v, on, onSelect }: { v: WxAirport; on: boolean; onSelect: () => void }) {
  const visM = usePersist(s => s.prefs.visMetres);
  const t = useT();
  const f = useFmt();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const lang = usePersist(s => s.prefs.lang);
  const simple = usePersist(s => s.prefs.experience === 'essential');
  const m = v.metar;
  const cat = m?.cat.cat;
  const drv = (k: 'vis' | 'ceiling') => (m?.cat.drivers.includes(k) && cat && cat !== 'VFR' ? ` drv c-${cat}` : '');
  const wx = m ? wxText(m, lang, false) : '';
  const sig = m ? /TS|FZ|PL|GR|\+|SS|DS|FC|VA/.test(m.wx.join(' ')) || m.clouds.some(c => c.type === 'CB') : false;
  const nowIso = new Date().toISOString();
  const next = tafNext(v.taf, Date.now(), 6);
  const w = m?.wind;
  const xw = v.worstXw;
  return (
    <button className={`wxcard${cat ? ` c-${cat}` : ''}${on ? ' on' : ''}`} onClick={onSelect} aria-pressed={on} title={v.ap?.name ?? v.icao}>
      <span className="wxc-h">
        <b className="wxc-code">{v.icao}</b>
        <CatBadge cat={cat} partial={m?.cat.partial} stale={v.metarStale} />
        {m?.type === 'SPECI' && <span className="tag tag-info">SPECI</span>}
        <span className="sp" />
        {m ? <Fresh stale={v.metarStale} label={<>{f.timeZ(m.time, v.tz)} <span className="age">{f.age(v.metarAge)}</span></>} /> : <span className="muted small">{t('wx.noMetar')}</span>}
      </span>
      <span className="wxc-city">{v.ap?.city ?? ''}</span>
      {!m && <CurrentWind v={v}>{null}</CurrentWind>}
      {m && (
        <>
          <span className="wxc-grid">
            <span className="wxc-cell">
              <span className="k">{t('wx.wind')}</span>
              <span className="v"><CurrentWind v={v}><WindReading wind={w} text={windShort(w ?? null, v.ap, magnetic, lang)} lang={lang} /></CurrentWind></span>
            </span>
            <span className={`wxc-cell${drv('vis')}`}>
              <span className="k">{t('wx.visShort')}</span>
              <span className="v">{visShort(m, lang, visM)}</span>
            </span>
            <span className={`wxc-cell${drv('ceiling')}`}>
              <span className="k">{t('wx.cigShort')}</span>
              <span className="v">{m.ceilingFt != null ? <>{new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA').format(m.ceilingFt)}<small>{lang === 'fr' ? 'pi' : 'ft'}</small></> : <span className="none">{t('wx.none')}</span>}</span>
            </span>
          </span>
          {wx && <span className={`wxc-wx${sig ? ' sig' : ''}`}>{wx}</span>}
          {next && (next.seq.length > 1 || next.temp || (next.seq[0] && next.seq[0].cat !== cat)) ? (
            <span className="wxc-trend">
              <span className="k">{t('wx.next6')}</span>
              {next.seq.map((x, i) => <span key={i}>{i > 0 && <span className="arr">→</span>}<b className={x.cat ? `tc-${x.cat}` : ''}>{x.cat ?? '—'}</b>{i > 0 && <span className="muted"> {f.time(x.at, v.tz)}</span>}</span>)}
              {next.temp && <span className="tmp">· {next.temp.label} <b className={`tc-${next.temp.cat}`}>{next.temp.cat}</b> <span className="muted">{f.timeDay(next.temp.from, v.tz, nowIso)}–{f.timeDay(next.temp.to, v.tz, next.temp.from)}</span></span>}
            </span>
          ) : next ? <span className="wxc-trend"><span className="k">{t('wx.next6')}</span><span className="muted">{t('wx.noChange')}</span></span> : null}
          {simple && v.taf && !v.tafExpired && <ForecastStrip v={v} />}
          <span className="wxc-foot">
            {(v.arr.length > 0 || v.dep.length > 0) ? (
              <span className="wxc-rwy"><span className="muted">{t('wx.arrShort')}</span> {v.arr.join(' ') || '—'}{v.dep.length > 0 && <> <span className="muted">{t('wx.depShort')}</span> {v.dep.join(' ')}</>}</span>
            ) : <span className="muted small">{t('rw.noAtis')}</span>}
            {xw?.sustained && <span className="wxc-xw" title={t('xw.title')}><span className="muted">XW · {v.atEnd(xw.runway).source}</span> {Math.round(xw.sustained.cross)}{xw.gust && Math.round(xw.gust.cross) > Math.round(xw.sustained.cross) ? `G${Math.round(xw.gust.cross)}` : ''}</span>}
            <RecChip v={v} pick={recommendNow(v, observedForPick(v))} />
            <span className="sp" />
            <span className="muted mono">{m.tempC ?? '—'}/{m.dewC ?? '—'}°{m.altimInHg != null ? ` A${m.altimInHg.toFixed(2)}` : ''}</span>
          </span>
        </>
      )}
    </button>
  );
}

// ---------------------------------------------------------------- decoded conditions block
function CloudBases({ c, lang }: { c: Conditions; lang: Lang }) {
  const t = useT();
  const layers = c.clouds.filter(l => !['SKC', 'CLR', 'NSC', 'NCD'].includes(l.cover)).slice().sort((a, b) => (b.baseFt ?? 0) - (a.baseFt ?? 0));
  if (!layers.length) {
    const clear = c.cavok ? 'CAVOK' : c.clouds[0]?.cover ?? null;
    return <div className="clouds"><div className="cloud-row"><span className="cname">{clear ?? '—'} <span>{clear && clear !== 'CAVOK' ? coverName(clear, lang) : clear === 'CAVOK' ? t('wx.cavokClouds') : t('wx.cloudsNotStated')}</span></span></div></div>;
  }
  return (
    <div className="clouds">
      {layers.map((l: CloudLayer, i) => {
        const cig = isCeilingLayer(l, c.ceilingFt);
        const name = coverName(l.cover, lang);
        const label = l.cover === 'VV' ? t('wx.vv') : `${name} · ${oktas[l.cover]}`;
        const caption = l.cover === 'VV' ? (cig ? `${name} · ${t('wx.ceiling')}` : name)
          : cig ? t('wx.ceiling')
          : l.cover === 'FEW' || l.cover === 'SCT' ? t('wx.notCeiling')
          : l.baseFt != null && c.ceilingFt != null && l.baseFt > c.ceilingFt ? t('wx.aboveCeiling') : null;
        return (
          <div key={i} className={`cloud-row${cig ? ' cig' : ''}`}>
            <CloudProfile cover={l.cover} />
            <div className="cloud-label">
              <span className="cname">{l.cover}{l.type ?? ''} <span>{label}</span></span>
              {l.type && <span className="cdesc">{l.type === 'CB' ? t('wx.cb') : t('wx.tcu')}</span>}
              {caption && <span className="cdesc">{caption}</span>}
            </div>
            <span className="cbase">{l.baseFt != null ? feet(l.baseFt, lang) : t('wx.heightUnknown')}</span>
          </div>
        );
      })}
    </div>
  );
}

function WeatherRose({ v, w, caption, selected, source }: {
  v: AirportView; w: Wind | null; caption: string; selected?: string | null; source: string;
}) {
  const t = useT();
  const lang = usePersist(s => s.prefs.lang);
  const magnetic = usePersist(s => s.prefs.magnetic);
  const rwySel = useLive(s => s.ui.rwySel[v.icao]) ?? selected ?? v.worstXw?.runway ?? null;
  const setRwy = (r: string) => useLive.getState().setUi({ rwySel: { ...useLive.getState().ui.rwySel, [v.icao]: r } });
  return (
    <div className="cond-wind" data-wind-source={source}>
      <span className="eyebrow">{t('wx.wind')} · {caption}</span>
      <span className="wind-big"><WindReading wind={w} text={windShort(w, v.ap, magnetic, lang)} lang={lang} /></span>
      <span className="wind-sub">{windLong(w, v.ap, magnetic, lang)}</span>
      <RunwayWindDiagram ap={v.ap} wind={w} selected={rwySel} inUse={v.inUse} onSelect={setRwy} size={250} caption={caption} bare />
    </div>
  );
}

function ConditionsBlock({ v, cond, cat, title, kindTag, kind, caption, extra, rose }: {
  v: AirportView; cond: Conditions; cat: CatResult; title: string; kindTag?: string; kind: 'obs' | 'prev' | 'tempo' | 'prob' | 'becmg'; caption: string; extra?: ReactNode; rose?: ReactNode;
}) {
  const visM = usePersist(s => s.prefs.visMetres);
  const t = useT();
  const f = useFmt();
  const lang = usePersist(s => s.prefs.lang);
  return (
    <section className={`conditions k-${kind}`} aria-label={title}>
      <div className="cond-h">
        <h3>{title}</h3>
        {kindTag && <span className="tag tag-info">{kindTag}</span>}
        <CatBadge cat={cat.cat} partial={cat.partial} />
      </div>
      <div className="cond-grid">
        {rose ?? <WeatherRose v={v} w={cond.wind} caption={caption} source={caption} />}
        <div style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
          <div>
            <span className="eyebrow">{t('wx.weather')}{kind === 'obs' && v.metar && ' · ' + v.metar.type + ' ' + f.timeZ(v.metar.time, v.tz)}</span>
            <div className={`cond-wx${cond.wx.length ? ' on' : ''}`}>{wxText(cond, lang)}</div>
          </div>
          <div className="vc-tiles">
            <div className={`vc-tile${cat.byVis ? ` c-${cat.byVis}` : ''}`}>
              <span className="eyebrow">{t('wx.vis')}</span>
              <div className="v">{visShort(cond, lang, visM)}</div>
              <div className="s">{visText(cond.vis, cond.cavok, lang, visM)}{cat.byVis ? ` · ${cat.byVis}` : ''}</div>
            </div>
            <div className={`vc-tile${cat.byCeiling ? ` c-${cat.byCeiling}` : ''}`}>
              <span className="eyebrow">{t('wx.ceiling')}</span>
              <div className="v">{cond.ceilingFt != null ? feet(cond.ceilingFt, lang) : t('wx.none')}</div>
              <div className="s">{cond.ceilingFt != null ? ceilingText(cond, lang) : t('wx.noBknOvc')}{cat.byCeiling ? ` · ${cat.byCeiling}` : ''}</div>
            </div>
          </div>
          <div>
            <span className="eyebrow">{t('wx.cloudBases')}</span>
            <CloudBases c={cond} lang={lang} />
          </div>
          {cat.drivers.length > 0 && cat.cat !== 'VFR' && <p className="small muted" style={{ margin: 0 }}>{t('wx.catBy', { x: cat.drivers.map(d => t(d === 'vis' ? 'wx.byVis' : 'wx.byCeiling')).join(' + ') })}</p>}
          {extra}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- TAF timeline with time cursor
function TafTimeline({ taf, tz, at, activeIdx, selIdx, onCursor, onSelect }: {
  taf: Taf; tz: string; at: number; activeIdx: number[]; selIdx: number | null; onCursor: (ms: number) => void; onSelect: (idx: number, ms: number) => void;
}) {
  const t = useT();
  const f = useFmt();
  const ref = useRef<HTMLDivElement>(null);
  const stripeId = useId();
  const [w, setW] = useState(640);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(e => setW(Math.max(300, e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  const t0 = Date.parse(taf.validFrom), t1 = Date.parse(taf.validTo);
  const LW = 84, PR = 8;
  const x = (ms: number) => LW + ((ms - t0) / (t1 - t0)) * (w - LW - PR);
  const msAt = (px: number) => t0 + Math.min(1, Math.max(0, (px - LW) / (w - LW - PR))) * (t1 - t0);
  const tempo = taf.groups.filter(g => g.kind === 'TEMPO');
  const prob = taf.groups.filter(g => g.kind === 'PROB');
  const localH = (ms: number) => (f.mode === 'utc' ? new Date(ms).getUTCHours() : Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms))));
  const step = (t1 - t0) / HOUR > 24 ? 6 : 3;
  const hours: number[] = [], midnights: number[] = [];
  for (let h = Math.ceil(t0 / HOUR) * HOUR; h <= t1; h += HOUR) {
    const hh = localH(h);
    if (hh % step === 0) hours.push(h);
    if (hh === 0 && h > t0 && h < t1) midnights.push(h);
  }
  const rows = [{ label: t('wx.prevailing'), key: 'p' }, ...(tempo.length ? [{ label: 'TEMPO', key: 't' }] : []), ...(prob.length ? [{ label: 'PROB', key: 'b' }] : [])];
  const TOP = 36, RH = 53, H = TOP + rows.length * RH + 6;
  const rowY = (k: string) => TOP + rows.findIndex(r => r.key === k) * RH;
  const now = Date.now();
  const dayLabel = (ms: number) => f.date(new Date(ms).toISOString(), tz, { weekday: 'short', day: 'numeric' });
  const pick = (e: ReactPointerEvent<SVGSVGElement>) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    onCursor(msAt(e.clientX - r.left));
  };
  return (
    <div className="taftl" ref={ref}>
      <svg width={w} height={H} role="img" aria-label={t('wx.tafTimeline')} onPointerDown={pick} style={{ touchAction: 'pan-y' }}>
        <defs>
          <pattern id={stripeId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="8" height="8" fill="var(--cf, #5d6f74)" /><rect width="3" height="8" fill="rgba(255,255,255,.35)" />
          </pattern>
        </defs>
        <text className="tt-day" x={LW} y={12}>{dayLabel(t0)}</text>
        {midnights.map(h => <text key={'d' + h} className="tt-day" x={x(h) + 4} y={12}>{dayLabel(h)}</text>)}
        {hours.map(h => (
          <g key={h} className="tt-tick">
            <line x1={x(h)} x2={x(h)} y1={TOP - 8} y2={H} />
            <text x={x(h)} y={TOP - 12} style={{ textAnchor: x(h) > w - 24 ? 'end' : x(h) < LW + 10 ? 'start' : 'middle' }}>{String(localH(h)).padStart(2, '0')}{f.mode === 'utc' ? 'Z' : ''}</text>
          </g>
        ))}
        {midnights.map(h => <line key={'m' + h} className="tt-mid" x1={x(h)} x2={x(h)} y1={2} y2={H} />)}
        {rows.map(r => <text key={r.key} className="tt-rl" x={4} y={rowY(r.key) + 21}>{r.label}</text>)}
        {rows.map(r => <text key={'wind-' + r.key} className="tt-rl" x={4} y={rowY(r.key) + 43}>{t('wx.wind')} / G</text>)}
        {taf.prevailing.map((s, i) => {
          const sf = Date.parse(s.from), st = Date.parse(s.to);
          const isAt = selIdx === s.groupIdx && sf <= at && at < st;
          return (
            <g key={i} className={`tt-seg cat-${s.cat.cat ?? 'none'}${s.transition ? ' trans' : ''}${isAt ? ' at' : ''}`}
              onPointerDown={e => { e.stopPropagation(); onSelect(s.groupIdx, Math.max(sf, Math.min(at, st - 1))); }}>
              <title>{taf.groups[s.groupIdx]?.raw ?? ''}{'\n'}{s.cat.cat ?? ''}</title>
              <rect style={s.transition ? { fill: `url(#${stripeId})` } : undefined} x={x(sf)} y={rowY('p') + 5} width={Math.max(2, x(st) - x(sf) - 1.5)} height={24} rx={4} />
              <WindTrack wind={s.cond.wind} lang={f.lang} x={x(sf)} y={rowY('p') + 33} width={x(st) - x(sf) - 1.5} />
              {x(st) - x(sf) > 38 && <text x={x(sf) + 6} y={rowY('p') + 21}>{s.transition ? 'BECMG' : s.cat.cat ?? '—'}</text>}
            </g>
          );
        })}
        {[...tempo, ...prob].map(g => {
          const k = g.kind === 'TEMPO' ? 't' : 'b';
          const gf = Date.parse(g.from), gt = Date.parse(g.to);
          const wd = Math.max(3, x(gt) - x(gf) - 1.5);
          return (
            <g key={g.idx} className={`tt-ovl ${g.kind === 'PROB' ? 'prob' : 'tempo'} cat-${g.cat.cat ?? 'none'}${selIdx === g.idx && activeIdx.includes(g.idx) ? ' at' : ''}`}
              onPointerDown={e => { e.stopPropagation(); onSelect(g.idx, Math.max(gf, Math.min(at, gt - 1))); }}>
              <title>{g.raw}</title>
              <rect x={x(gf)} y={rowY(k) + 6} width={wd} height={22} rx={4} />
              <WindTrack wind={g.stated.wind ?? null} lang={f.lang} x={x(gf)} y={rowY(k) + 33} width={wd} />
              {wd > 44 && <text x={x(gf) + 6} y={rowY(k) + 21}>{g.kind === 'PROB' ? `${g.prob}%${g.probTempo ? ' T' : ''} ` : ''}{g.cat.cat ?? ''}</text>}
            </g>
          );
        })}
        {now > t0 && now < t1 && <line className="tt-now" x1={x(now)} x2={x(now)} y1={TOP - 8} y2={H} />}
        <line className="tt-cursor" x1={x(at)} x2={x(at)} y1={TOP - 6} y2={H} />
        <circle className="tt-cursor-head" cx={x(at)} cy={TOP - 6} r={5} />
      </svg>
    </div>
  );
}

type TafCursor = { at: number | null; group: number | null };
type InitialGroup = { at: number; idx: number };

function TafPanel({ v, cursor, onCursor }: { v: AirportView; cursor: TafCursor; onCursor: (next: Partial<TafCursor>) => void }) {
  const visM = usePersist(s => s.prefs.visMetres);
  const t = useT();
  const f = useFmt();
  const lang = usePersist(s => s.prefs.lang);
  const { at: tafAt, group: selRaw } = cursor;
  const taf = v.taf!;
  const t0 = Date.parse(taf.validFrom), t1 = Date.parse(taf.validTo);
  const now = Date.now();
  const clamp = (ms: number) => Math.min(t1 - 60_000, Math.max(t0, ms));
  const at = clamp(tafAt ?? now);
  const following = tafAt == null && now >= t0 && now < t1;
  const prev = prevailingAt(taf, new Date(at));
  const overlays = overlaysAt(taf, new Date(at));
  const activeIdx = [...(prev ? [prev.groupIdx] : []), ...overlays.map(g => g.idx)];
  const selIdx = selRaw != null && activeIdx.includes(selRaw) ? selRaw : prev?.groupIdx ?? null;
  const setAt = (ms: number | null) => onCursor({ at: ms == null ? null : clamp(ms) });
  const select = (idx: number | null, ms?: number) => onCursor({ group: idx, ...(ms != null ? { at: clamp(ms) } : {}) });
  const nudge = (h: number) => setAt(at + h * HOUR);
  const rel = Math.round((at - now) / (15 * 60_000)) * 15;
  const relLabel = following || Math.abs(rel) < 15 ? t('wx.now') : rel > 0 ? t('wx.fromNow', { h: fmtRel(rel) }) : t('wx.ago', { h: fmtRel(-rel) });
  const selGroup = selIdx != null ? taf.groups[selIdx] : null;
  const isPrevSel = prev && selIdx === prev.groupIdx;
  const cond = isPrevSel ? prev!.cond : selGroup?.cond ?? null;
  const cat = isPrevSel ? prev!.cat : selGroup?.cat ?? null;
  const kind = !selGroup ? 'prev' : selGroup.kind === 'TEMPO' ? 'tempo' : selGroup.kind === 'PROB' ? 'prob' : isPrevSel && prev?.transition ? 'becmg' : 'prev';
  const elLabel = (g: TafGroup | null, segFrom?: string, segTo?: string) => {
    if (!g) return '';
    const head = g.kind === 'PROB' ? `PROB${g.prob}${g.probTempo ? ' TEMPO' : ''}` : g.kind === 'BASE' ? t('wx.base') : g.kind;
    return `${head} ${f.timeDay(segFrom ?? g.from, v.tz, new Date(at).toISOString())}–${f.timeDay(segTo ?? g.to, v.tz, segFrom ?? g.from)}`;
  };
  const elements: Array<{ idx: number; k: string; label: string; cat: CatResult; cond: Conditions }> = [
    ...(prev ? [{ idx: prev.groupIdx, k: prev.transition ? 'BECMG' : 'PREV', label: `${t('wx.prevailing')} · ${elLabel(taf.groups[prev.groupIdx], prev.from, prev.to)}`, cat: prev.cat, cond: prev.cond }] : []),
    ...overlays.map(g => ({ idx: g.idx, k: g.kind, label: elLabel(g), cat: g.cat, cond: g.cond })),
  ];
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="taf-meta">
        <b style={{ color: 'var(--ink)' }}>TAF {taf.station}</b>
        <span>{t('wx.issued', { t: f.timeDay(taf.issued, v.tz, null) })}</span>
        <span>· {f.timeDay(taf.validFrom, v.tz, null)} → {f.timeDay(taf.validTo, v.tz, taf.validFrom)}</span>
        {v.tafExpired && <span className="tag tag-warn">{t('wx.tafExpired')}</span>}
        {taf.amended && <span className="tag tag-info">AMD</span>}
        <SourceTag s={v.wx?.tafSource} />
      </div>
      <div className="cursor-row">
        <div>
          <div className="cursor-time">{f.timeDay(new Date(at).toISOString(), v.tz, new Date(now).toISOString())} <small className="muted" style={{ fontSize: 14 }}>{f.zone(new Date(at).toISOString(), v.tz)}</small></div>
          <div className="cursor-sub">{relLabel} · {t('wx.withinTaf')}</div>
        </div>
        <div className="cursor-btns">
          <button className="btn btn-sm" onClick={() => nudge(-1)} disabled={at <= t0}>−1 h</button>
          <button className={`btn btn-sm${following ? ' btn-quiet' : ''}`} onClick={() => onCursor({ at: null, group: null })} disabled={now < t0 || now >= t1}>{t('wx.now')}</button>
          <button className="btn btn-sm" onClick={() => nudge(1)} disabled={at >= t1 - HOUR / 2}>+1 h</button>
        </div>
      </div>
      <input className="slider" type="range" min={t0} max={t1 - 60_000} step={30 * 60_000} value={at} onChange={e => setAt(Number(e.target.value))} aria-label={t('wx.tafTime')} aria-valuetext={f.timeDay(new Date(at).toISOString(), v.tz, null)} />
      <TafTimeline taf={taf} tz={v.tz} at={at} activeIdx={activeIdx} selIdx={selIdx} onCursor={ms => setAt(ms)} onSelect={(idx, ms) => select(idx, ms)} />
      <div className="cat-legend">
        <span className="cat sm cat-VFR">VFR</span><span className="cat sm cat-MVFR">MVFR</span><span className="cat sm cat-IFR">IFR</span><span className="cat sm cat-LIFR">LIFR</span>
        <span>· {t('wx.legendTimeline')}</span>
      </div>
      <div>
        <span className="eyebrow">{t('wx.inForce')}</span>
        <div className="elements" style={{ marginTop: 8 }}>
          {elements.map(e => (
            <button key={e.idx} className={`el-card cat-${e.cat.cat ?? 'none'} k-${e.k}${selIdx === e.idx ? ' on' : ''}`} onClick={() => select(e.idx)} aria-pressed={selIdx === e.idx}>
              <b>{e.cat.cat ?? '—'}</b>
              <span>{e.label}</span>
              <span>{condSummary(e.cond, lang, visM)}</span>
            </button>
          ))}
          {!elements.length && <p className="muted">{t('noData')}</p>}
        </div>
      </div>
      {cond && cat && (
        <ConditionsBlock v={v} cond={cond} cat={cat} kind={kind as 'prev'} caption="TAF"
          title={elements.find(e => e.idx === selIdx)?.label ?? ''}
          kindTag={kind === 'tempo' ? t('wx.temporary') : kind === 'prob' ? t('wx.probability', { p: selGroup?.prob ?? '' }) : kind === 'becmg' ? t('wx.becmgNote') : undefined} />
      )}
      <div>
        <span className="eyebrow">{t('wx.rawTaf')}</span>
        <div className="taflines" style={{ marginTop: 8 }}>
          {taf.groups.map(gr => (
            <button key={gr.idx} className={`tafline k-${gr.kind}${activeIdx.includes(gr.idx) ? ' at' : ''}`} onClick={() => { const gf = Date.parse(gr.from), gt = Date.parse(gr.to); select(gr.idx, at >= gf && at < gt ? at : gf); }} aria-pressed={selIdx === gr.idx}>
              <HighlightedRaw raw={gr.raw} tokens={tafGroupTokens(gr).map(tk => ({ ...tk, start: tk.start - gr.tokens[0].start, end: tk.end - gr.tokens[0].start }))} />
              <CatBadge cat={gr.cat.cat} small />
            </button>
          ))}
          {taf.remarks && <span className="mono small muted" style={{ padding: '4px 8px' }}>RMK {taf.remarks}</span>}
        </div>
        <p className="small muted">{t('wx.tafNever')}</p>
      </div>
    </div>
  );
}

const fmtRel = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')}` : ''}`);

// ---------------------------------------------------------------- detail
function WxDetail({ v, views, onBack, focusIcao, initialGroup }: {
  v: WxAirport; views: AirportView[]; onBack?: () => void; focusIcao?: string; initialGroup?: InitialGroup;
}) {
  const visM = usePersist(s => s.prefs.visMetres);
  const t = useT();
  const f = useFmt();
  const savedTab = usePersist(s => s.prefs.wxTab);
  const [localTab, setLocalTab] = useState<typeof savedTab>(initialGroup ? 'taf' : savedTab);
  const tab = focusIcao ? localTab : savedTab;
  const lang = usePersist(s => s.prefs.lang);
  const rvrM = usePersist(s => s.prefs.rvrMetres);
  const setPref = usePersist(s => s.setPref);
  const chooseTab = (next: typeof savedTab) => focusIcao ? setLocalTab(next) : setPref('wxTab', next);
  const back = useRef<HTMLButtonElement>(null);
  const active = !!onBack;
  // On small screens a tapped card can be several screens down the list. Bring the
  // station header into view on selection only, never on a regular feed refresh.
  useLayoutEffect(() => {
    if (!active || !back.current?.offsetWidth) return;
    back.current.focus({ preventScroll: true });
    back.current.scrollIntoView({ block: 'start' });
  }, [active, v.icao]);
  const simple = usePersist(s => s.prefs.experience === 'essential');
  const sharedOpen = useLive(s => Boolean(s.ui.expanded[`wxw:${v.icao}`]));
  const [localOpen, setLocalOpen] = useState(sharedOpen);
  const xwOpen = focusIcao ? localOpen : sharedOpen;
  const toggle = useLive(s => s.toggleExpanded);
  const sharedAt = useLive(s => s.ui.tafAt[v.icao]) ?? null;
  const sharedGroup = useLive(s => s.ui.tafGroup[v.icao]) ?? null;
  const [localCursor, setLocalCursor] = useState<TafCursor>(() => initialGroup
    ? { at: initialGroup.at, group: initialGroup.idx } : { at: sharedAt, group: sharedGroup });
  const cursor = focusIcao ? localCursor : { at: sharedAt, group: sharedGroup };
  const { at: tafAt, group: tafSel } = cursor;
  const moveCursor = (next: Partial<TafCursor>) => {
    if (focusIcao) return setLocalCursor(prev => ({ ...prev, ...next }));
    const { ui, setUi } = useLive.getState();
    setUi({
      ...(next.at !== undefined && { tafAt: { ...ui.tafAt, [v.icao]: next.at } }),
      ...(next.group !== undefined && { tafGroup: { ...ui.tafGroup, [v.icao]: next.group } }),
    });
  };
  const now = useNow(60_000);
  const m = v.metar, taf = v.taf;
  const selected = useLive(s => s.ui.rwySel[v.icao]);
  const demo = usePersist(s => s.prefs.demo);
  const end = roseEnd(selected, v.atisStale ? [] : v.arr, v.inUse, v.worstXw?.runway, v.ap, v.atEnd);
  const observed = v.atEnd(end ?? '');
  const label = (o: WindObservation) => {
    const name = o.source === 'AeroView' ? ['AeroView', o.station !== v.icao && o.station].filter(Boolean).join(' · ')
      : m && v.metarStale ? t('wx.windStale')
      : m && !demo && fieldAirports.includes(v.icao) && o.wind && !o.wind.missing ? t('wx.windBackup') : 'METAR';
    return o.at ? name + ' · ' + f.timeZ(o.at, v.tz) : name;
  };
  const rose = <WeatherRose v={v} w={observed.wind} selected={end} source={observed.source}
    caption={label(observed) + (end && v.hasSensors && observed.station !== 'RWY ' + end ? ' · ' + end : '')} />;
  // The forecast cursor uses only the selected TAF group.
  const tafWind = useMemo(() => {
    if (tab !== 'taf' || !taf) return null;
    const t0 = Date.parse(taf.validFrom), t1 = Date.parse(taf.validTo);
    const at = Math.min(t1 - 60_000, Math.max(t0, tafAt ?? Date.now()));
    const p = prevailingAt(taf, new Date(at));
    const ov = overlaysAt(taf, new Date(at));
    const g = tafSel != null ? (ov.find(o => o.idx === tafSel) ?? null) : null;
    const cond = g ? g.cond : p?.cond;
    return { wind: cond?.wind ?? null, wx: cond?.wx ?? [], at };
  }, [tab, taf, tafAt, tafSel]);
  const wind = tafWind ? tafWind.wind : observed.wind;
  const xw = tafWind ? xwFor(v, wind) : { worst: v.worstXw, tail: v.windsInUse ? v.tail : [], assess: v.assess, status: v.windStatus };
  const tafLabel = tafWind ? 'TAF ' + f.timeZ(new Date(tafWind.at).toISOString(), v.tz) : null;
  const crossSource = v.atEnd(xw.worst?.runway ?? end ?? '');
  const pick = tafWind ? recommendNow(v, wind, tafWind.at, tafWind.wx) : recommendNow(v, observedForPick(v));
  const pickSource = v.atEnd(pick.best?.id ?? end ?? '');
  return (
    <div className="wxd">
      <header className="wxd-h">
        <div>
          {onBack && <button ref={back} className="btn btn-sm btn-quiet back-btn" onClick={onBack}><Icon.back />{t('wx.allAirports')}</button>}
          <div className="name">{v.ap?.name ?? v.icao} <TmiBadge icao={v.icao} /></div>
          <div className="big">{v.icao}<CatBadge cat={m?.cat.cat} partial={m?.cat.partial} large stale={v.metarStale} />{m?.type === 'SPECI' && <span className="tag tag-info">SPECI</span>}
            {!focusIcao && <AirportFocusButton icao={v.icao} compact />}
          </div>
        </div>
        <div className="small" style={{ textAlign: 'right' }}>
          {m ? <Fresh stale={v.metarStale} label={m.type + ' · ' + t('wx.obsAge', { t: f.timeZ(m.time, v.tz), a: f.age(v.metarAge) })} /> : <span className="muted">{t('wx.noMetar')}</span>}
          <div style={{ marginTop: 4 }}><SourceTag s={v.wx?.metarSource} /> {taf && v.wx?.tafSource !== v.wx?.metarSource && <SourceTag s={v.wx?.tafSource} />}</div>
        </div>
      </header>
      <div className="pill-tabs" role="tablist" aria-label={t('wx.title')}>
        <button role="tab" aria-selected={tab === 'metar'} className={tab === 'metar' ? 'on' : ''} onClick={() => chooseTab('metar')}>{observed.source === 'AeroView' ? 'AeroView' : t('wx.tabMetar')}</button>
        <button role="tab" aria-selected={tab === 'taf'} className={tab === 'taf' ? 'on' : ''} onClick={() => chooseTab('taf')}>{t('wx.tabTaf')}</button>
        <button role="tab" aria-selected={tab === 'disc'} className={tab === 'disc' ? 'on' : ''} onClick={() => chooseTab('disc')}>{t('wx.tabDisc')}</button>
        <button role="tab" aria-selected={tab === 'models'} className={tab === 'models' ? 'on' : ''} onClick={() => chooseTab('models')}>{lang === 'fr' ? 'Modèles' : 'Models'}</button>
      </div>

      {tab === 'models' && <ModelForecast icao={v.icao} tz={v.tz} now={now} />}
      {tab === 'metar' && <FieldPanel icao={v.icao} v={v} weather />}

      {tab !== 'models' && (tab !== 'taf' || tafWind) && <>
        <div>
          <button className={`xw-bar st-${xw.status}`} aria-expanded={xwOpen} onClick={() => focusIcao ? setLocalOpen(!xwOpen) : toggle(`wxw:${v.icao}`)}>
            <XwSummary assess={xw.assess} rw={xw.worst} tail={xw.tail} allEnds={!v.windsInUse} obsLabel={tafLabel ?? (crossSource.at ? label(crossSource) : undefined)} />
          </button>
          {xwOpen && <div className="xw-drop"><CrosswindDetail v={v} wind={wind} caption={tafWind ? 'TAF' : observed.source}
            defaultEnd={tafWind ? xw.worst?.runway : end} atEnd={!tafWind && v.hasSensors ? v.atEnd : undefined}
            note={!tafWind && observed.at ? <span className="small muted">{label(observed)}</span> : null} /></div>}
        </div>
      </>}
      {tab === 'metar' && (
        m ? (
          <>
            <ConditionsBlock v={v} cond={m} cat={m.cat} kind="obs" caption="METAR" rose={rose} title={v.hasSensors ? t('wx.currentConditions') : t('wx.observedAt', { t: f.timeZ(m.time, v.tz) })} extra={
              <div className="kvs">
                <Kv k={t('wx.temp')}>{m.tempC ?? '—'}° / {m.dewC ?? '—'}°C</Kv>
                <Kv k={t('wx.altim')}><span className="mono">{m.altimInHg != null ? `${m.altimInHg.toFixed(2)} inHg` : '—'}{m.altimHpa != null ? ` · ${m.altimHpa} hPa` : ''}</span></Kv>
                {v.rvr.length > 0 && <Kv k="RVR"><span className="rvr-list" title={t('rvr.hint')}>{v.rvr.map(r => (
                  <span key={r.raw} className={`rvr-v ${r.band}`}>{rvrText(r, lang, rvrM)}{r.band === 'belowCat1' || r.band === 'belowCat2' ? <span className="muted"> — {t(`rvr.${r.band}`)}</span> : null}{v.inUse.includes(r.rwy) ? <span className="muted"> · {t('rvr.inUse')}</span> : null}</span>
                ))}<span className="mono muted small">{m.rvr.join(' ')}</span></span></Kv>}
                {(v.arr.length > 0 || v.dep.length > 0) && <Kv k={t('wx.rwys')}><span className="mono">{v.arr.join(' ')}{v.dep.length ? ` / ${v.dep.join(' ')}` : ''}</span> <span className="muted">ATIS {v.atis?.letter ?? ''}</span></Kv>}
              </div>
            } />
            <div>
              <span className="eyebrow">{t('wx.rawMetar')}</span>
              <pre className="raw" style={{ marginTop: 8 }}><HighlightedRaw raw={m.raw} tokens={m.tokens} /></pre>
              {v.wx && v.wx.recent.length > 1 && (
                <Disclosure summary={<>{t('wx.recent')} ({v.wx.recent.length})</>}>
                  <ul className="recent">{v.wx.recent.map(r => <li key={r.raw}><span className="mono small">{r.raw}</span> <SourceTag s={r.source} /></li>)}</ul>
                </Disclosure>
              )}
            </div>
          </>
        ) : <>{v.hasSensors && rose}<p className="empty">{t('wx.noMetar')}</p></>
      )}
      {tab === 'taf' && (taf ? <TafPanel v={v} cursor={cursor} onCursor={moveCursor} /> : <p className="empty">{t('wx.noTaf')}</p>)}
      {tab === 'disc' && <WxDiscussion v={v} views={views} now={now} focusIcao={focusIcao} />}
      {tab !== 'models' && (tab !== 'taf' || tafWind) &&
        <Disclosure key={simple ? 'simple' : 'full'} className="v2-rec" open={!simple} summary={t('v2.runwayAnalysis')}>
          <RwyRec v={v} pick={pick} atEnd={!tafWind && v.hasSensors ? v.atEnd : undefined} wind={tafWind ? wind : pickSource.wind}
            caption={tafLabel ?? ((v.hasSensors && pick.best ? pick.best.id + ' · ' : '') + label(pickSource))}
            showTaf={!tafWind} noObs={!tafWind && !m}
            staleAge={!tafWind && m && v.metarStale && pickSource.source === 'METAR' ? f.age(v.metarAge) : null} />
        </Disclosure>
      }
      {tab !== 'models' && <p className="small muted">{t('wx.catNote')}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- stack: every airport full width, one under the other
const CAT_RANK: Record<string, number> = { LIFR: 0, IFR: 1, MVFR: 2, VFR: 3 };

function returnToAirport(selector: string) {
  requestAnimationFrame(() => {
    const trigger = document.querySelector<HTMLButtonElement>(selector);
    trigger?.focus({ preventScroll: true });
    trigger?.scrollIntoView({ block: 'center' });
  });
}

function WxStack({ views, all }: { views: WxAirport[]; all: WxAirport[] }) {
  const visM = usePersist(s => s.prefs.visMetres);
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const setPref = usePersist(s => s.setPref);
  const lang = prefs.lang;
  const [open, setOpen] = useState<string | null>(() => useLive.getState().ui.focusAirport);
  const focus = useLive(s => s.ui.focusAirport);
  useEffect(() => {
    if (focus) {
      setOpen(focus);
      requestAnimationFrame(() => document.getElementById('wxs-' + focus)?.scrollIntoView({ block: 'start' }));
    }
  }, [focus]);
  // raw METAR / TAF: hidden in a collapsible section per airport
  const [rawOpen, setRawOpen] = useState<Set<string>>(new Set());
  // The table needs a certain width, which depends on the fonts of the device and on the values. When a value does
  // not fit its column, the rows are stacked instead (as on narrow screens) until there is clearly more room.
  const gridRef = useRef<HTMLDivElement>(null);
  const [cardsAt, setCardsAt] = useState<number | null>(null);   // width at which the table did not fit
  useEffect(() => { setCardsAt(null); }, [lang, visM, prefs.magnetic, prefs.timeMode, views.length]);
  useEffect(() => {
    const g = gridRef.current;
    if (!g) return;
    const check = () => {
      const w = g.clientWidth;
      if (cardsAt != null) { if (w > cardsAt + 60) setCardsAt(null); return; }
      const head = g.querySelector('.wxs-head');
      if (!head || getComputedStyle(head).display === 'none') return;   // narrow screen: stacked already
      const tooWide = [...g.querySelectorAll('.wxs-head, .wxs-main, .wxs-head > *, .wxs-main > *')].some(e => e.scrollWidth > e.clientWidth + 1);
      if (tooWide) setCardsAt(w);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(g);
    return () => ro.disconnect();
  }, [cardsAt, views]);
  const setRaw = (icao: string, on: boolean) => setRawOpen(s => { const n = new Set(s); if (on) n.add(icao); else n.delete(icao); return n; });
  const rows = prefs.wxStackSort === 'worst'
    ? [...views].sort((a, b) => (CAT_RANK[a.metar?.cat.cat ?? ''] ?? 4) - (CAT_RANK[b.metar?.cat.cat ?? ''] ?? 4) || (b.worstXw?.sustained?.cross ?? 0) - (a.worstXw?.sustained?.cross ?? 0))
    : views;
  const nowIso = new Date().toISOString();
  return (
    <div className={`wxs${cardsAt != null ? ' as-cards' : ''}`} data-wxs-layout={cardsAt != null ? 'stacked' : 'table'}>
      <div className="wxs-tools">
        <Seg label={t('wx.sort')} small value={prefs.wxStackSort} onChange={x => setPref('wxStackSort', x)} options={[{ v: 'scope', label: t('wx.sortScope') }, { v: 'worst', label: t('wx.sortWorst') }]} />
        <button className="btn btn-sm" onClick={() => setRawOpen(new Set(views.map(v => v.icao)))}>{t('wx.rawOpenAll')}</button>
        <button className="btn btn-sm btn-quiet" onClick={() => setRawOpen(new Set())} disabled={!rawOpen.size}>{t('wx.rawCloseAll')}</button>
      </div>
      {/* one grid for the header and every row (the rows share its columns): each column is as wide as its widest
          value, and a cell wraps between its parts rather than running into the next column (1.55.1) */}
      <div className="wxs-grid" ref={gridRef}>
      <div className="wxs-head" aria-hidden="true">
        <span>{t('wx.stackAirport')}</span><span>{t('wx.stackObs')}</span><span>{t('wx.wind')}</span><span>{t('wx.visShort')}</span><span>{t('wx.cigShort')}</span><span>{t('wx.stackWx')}</span><span>{t('wx.stackTemp')}</span><span>{t('wx.stackRwy')}</span><span>{t('wx.next6')}</span>
      </div>
      {rows.map(v => {
        const m = v.metar;
        const cat = m?.cat.cat;
        const drv = (k: 'vis' | 'ceiling') => (m?.cat.drivers.includes(k) && cat && cat !== 'VFR' ? ` drv c-${cat}` : '');
        const w = m?.wind;
        const xw = v.worstXw;
        const next = tafNext(v.taf, Date.now(), 6);
        const wx = m ? wxText(m, lang, false) : '';
        const sig = m ? /TS|FZ|PL|GR|\+|SS|DS|FC|VA/.test(m.wx.join(' ')) || m.clouds.some(c => c.type === 'CB') : false;
        const isOpen = open === v.icao;
        return (
          <div key={v.icao} className={`wxs-row${cat ? ` c-${cat}` : ''}${isOpen ? ' open' : ''}`} id={`wxs-${v.icao}`}>
            <button className="wxs-main" onClick={() => { setOpen(isOpen ? null : v.icao); if (!isOpen) setPref('selected', v.icao); }} aria-expanded={isOpen} title={t(isOpen ? 'wx.stackClose' : 'wx.stackOpen', { x: v.icao })}>
              <span className="wxs-ap"><b>{v.icao}</b><CatBadge cat={cat} partial={m?.cat.partial} small stale={v.metarStale} />{m?.type === 'SPECI' && <span className="tag tag-info">SPECI</span>}<span className="wxs-city">{v.ap?.city ?? ''}</span></span>
              <span className="wxs-obs" data-k={t('wx.stackObs')}>{m ? <Fresh stale={v.metarStale} label={<>{f.timeZ(m.time, v.tz)} <span className="age">{f.age(v.metarAge)}</span></>} /> : <span className="muted">{t('wx.noMetar')}</span>}</span>
              <span className="wxs-c" data-k={t('wx.wind')}><CurrentWind v={v}><WindReading wind={w} text={windShort(w ?? null, v.ap, prefs.magnetic, lang)} lang={lang} /></CurrentWind></span>
              <span className={`wxs-c${drv('vis')}`} data-k={t('wx.visShort')}>{m ? <>{visShort(m, lang, false)}{visM && m.vis?.sm != null && !m.cavok && <small className="alt">{metresAfter(m.vis.sm, lang, true).trim()}</small>}</> : '—'}</span>
              <span className={`wxs-c${drv('ceiling')}`} data-k={t('wx.cigShort')}>{m ? (m.ceilingFt != null ? <>{new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA').format(m.ceilingFt)}<small>{lang === 'fr' ? 'pi' : 'ft'}</small></> : <span className="none">{t('wx.none')}</span>) : '—'}</span>
              <span className={`wxs-wx${sig ? ' sig' : ''}`} data-k={t('wx.stackWx')}>{wx || <span className="muted">—</span>}</span>
              <span className="wxs-c mono" data-k={t('wx.stackTemp')}>{m ? <><span className="u">{m.tempC ?? '—'}/{m.dewC ?? '—'}°</span>{m.altimInHg != null ? <> <small className="u">A{m.altimInHg.toFixed(2)}</small></> : null}</> : '—'}</span>
              <span className="wxs-rwy" data-k={t('wx.stackRwy')}>
                {(v.arr.length > 0 || v.dep.length > 0) ? <><span className="u"><span className="muted">{t('wx.arrShort')}</span> {v.arr.join(' ') || '—'}</span>{v.dep.length > 0 && <> <span className="u"><span className="muted">{t('wx.depShort')}</span> {v.dep.join(' ')}</span></>}</> : <span className="muted">{t('rw.noAtis')}</span>}
                {xw?.sustained && <> <span className="wxs-xw">{v.atEnd(xw.runway).source} <span className="u">XW {Math.round(xw.sustained.cross)}{xw.gust && Math.round(xw.gust.cross) > Math.round(xw.sustained.cross) ? `G${Math.round(xw.gust.cross)}` : ''}</span></span></>}
              </span>
              <span className="wxs-trend" data-k={t('wx.next6')}>
                {next ? (next.seq.length > 1 || next.temp || (next.seq[0] && next.seq[0].cat !== cat)) ? (
                  <>{next.seq.map((x, i) => <Fragment key={i}>{i > 0 && ' '}<span className="u">{i > 0 && <span className="arr">→</span>}<b className={x.cat ? `tc-${x.cat}` : ''}>{x.cat ?? '—'}</b>{i > 0 && <span className="muted"> {f.time(x.at, v.tz)}</span>}</span></Fragment>)}
                    {next.temp && <> <span className="tmp"><span className="u">· {next.temp.label}</span> <span className="u"><b className={`tc-${next.temp.cat}`}>{next.temp.cat}</b> <span className="muted">{f.timeDay(next.temp.from, v.tz, nowIso)}–{f.timeDay(next.temp.to, v.tz, next.temp.from)}</span></span></span></>}</>
                ) : <span className="muted">{t('wx.noChange')}</span> : <span className="muted">—</span>}
              </span>
            </button>
            {(m || v.taf) && (
              <details className="wxs-rawbox" open={rawOpen.has(v.icao)} onToggle={e => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== rawOpen.has(v.icao)) setRaw(v.icao, o); }}>
                <summary><Icon.chevron />{m && v.taf ? t('wx.rawBoth') : m ? 'METAR' : 'TAF'}</summary>
                {m && <pre className="raw wxs-raw"><HighlightedRaw raw={m.raw} tokens={m.tokens} /></pre>}
                {v.taf && (
                  <div className="raw wxs-raw wxs-taf">
                    {v.taf.groups.map(gr => <div key={gr.idx} className={`k-${gr.kind}`}><HighlightedRaw raw={gr.raw} tokens={tafGroupTokens(gr).map(tk => ({ ...tk, start: tk.start - gr.tokens[0].start, end: tk.end - gr.tokens[0].start }))} /></div>)}
                  </div>
                )}
              </details>
            )}
            {isOpen && <div className="wxs-detail wxd-panel"><WxDetail v={v} views={all} onBack={() => {
              setOpen(null);
              returnToAirport(`#wxs-${v.icao} .wxs-main`);
            }} /></div>}
          </div>
        );
      })}
      </div>
      {!views.length && <p className="empty">{t('side.noneMonitored')}</p>}
    </div>
  );
}

export function WeatherView({ views: airports, focusIcao, initialGroup }: {
  views: AirportView[]; focusIcao?: string; initialGroup?: InitialGroup;
}) {
  const { ready, focusImpact, open, archive } = useShift();
  const shiftVisible = usePersist(s => !s.prefs.hiddenSections.includes('shift'));
  const views = useWeatherAirports(focusIcao ? airports.filter(a => a.icao === focusIcao) : airports);
  const t = useT();
  const selected = usePersist(s => s.prefs.selected);
  const layout = usePersist(s => s.prefs.wxLayout);
  const setPref = usePersist(s => s.setPref);
  const mobileDetail = useLive(s => s.ui.mobileDetail);
  const setUi = useLive(s => s.setUi);
  const focus = useLive(s => s.ui.focusAirport);
  const [category, setCategory] = useState<string>('');
  const counts = CAT_ORDER.map(c => [c, views.filter(x => x.metar?.cat.cat === c).length] as const).filter(([, n]) => n);
  const selectedView = views.find(x => x.icao === selected);
  // Never retain a filter that would conceal an external airport selection or a changed observation.
  const filter = selectedView?.metar?.cat.cat === category ? category : '';
  const visible = filter ? views.filter(x => x.metar?.cat.cat === filter) : views;
  const v = selectedView ?? views[0];
  useEffect(() => {
    if (!focusIcao && focus) setUi({ focusAirport: null });
    if (category && !filter) setCategory('');
  }, [setUi, focusIcao, focus, category, filter]);
  const choose = (key: string) => {
    const next = key === filter ? '' : key;
    setCategory(next);
    if (next && selectedView?.metar?.cat.cat !== next) {
      const match = views.find(x => x.metar?.cat.cat === next);
      if (match) setPref('selected', match.icao);
    }
    document.querySelector('.wx-list')?.scrollTo({ top: 0 });
  };
  const fr = usePersist(s => s.prefs.lang === 'fr');
  const detail = v && (
    <section className="panel wxd-panel" aria-label={`${v.icao} ${t('wx.title')}`}>
      <div className="panel-b" style={{ paddingTop: 18 }}>
        <Confidence id={v.icao} history={archive.weather}/>
        <WxDetail key={focusIcao} v={v} views={views} focusIcao={focusIcao}
          initialGroup={focusIcao ? initialGroup : undefined} onBack={!focusIcao && mobileDetail ? () => {
            setUi({ mobileDetail: false });
            returnToAirport('#wxlist .wxcard.on');
          } : undefined} />
      </div>
    </section>
  );
  if (focusIcao) return detail ?? <p className="empty">{t('noData')}</p>;
  const sectionSwitch = ready && shiftVisible ? <div className="weather-page-switch"><button className="btn btn-sm"
    onClick={() => { open('planning'); setPref('view', 'shift'); }}><Icon.calendar />
    {fr ? 'Briefings de planification' : 'Planning briefings'}<Icon.chevron /></button>
    {ready && shiftVisible && v && HUBS.includes(v.icao) && <button className="btn btn-sm"
      onClick={() => { focusImpact(v.icao); open('impact'); setPref('view','shift'); }}>
      {t('find.impact')} · {v.icao}
    </button>}</div> : null;
  const filters = <>
    {counts.length > 0 && (
    <div className="wx-filter" role="group" aria-label={fr ? 'Filtrer par catégorie de vol observée' : 'Filter by observed flight category'}>
      <button aria-pressed={!filter} onClick={() => choose('')}>{fr ? 'Tous' : 'All'} <b>{views.length}</b></button>
      {counts.map(([c, n]) => <button key={c} className={`tc-${c}`} aria-pressed={filter === c}
        onClick={() => choose(c)}>{c} <b>{n}</b></button>)}
    </div>
  )}</>;
  const layoutSeg = <Seg label={t('wx.layout')} small value={layout} onChange={x => setPref('wxLayout', x)} options={[{ v: 'cards', label: t('wx.cards') }, { v: 'stack', label: t('wx.stack') }]} />;
  if (layout === 'stack') {
    return (
      <>{sectionSwitch}<Panel id="wxstack" className="wxstack-panel" title={t('wx.title')} actions={layoutSeg}>
        {filters}
        {v && <Confidence id={v.icao} history={archive.weather}/>}
        <WxStack views={visible} all={views} />
      </Panel></>
    );
  }
  return (
    <>{sectionSwitch}<div className={`wx-layout${mobileDetail && v ? ' has-detail' : ''}`}>
      <Panel id="wxlist" className="wxlist-panel" title={t('wx.title')} actions={layoutSeg}>
        {filters}
        <div className="wx-list">
          {visible.map(x => <WxCard key={x.icao} v={x} on={x.icao === v?.icao} onSelect={() => { setPref('selected', x.icao); setUi({ mobileDetail: true }); }} />)}
          {!views.length && <p className="empty">{t('side.noneMonitored')}</p>}
        </div>
      </Panel>
      {detail}
    </div></>
  );
}
