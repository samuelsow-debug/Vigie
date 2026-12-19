// Demand & capacity: FAA AADC arrival demand per hour (stacked by flight status) against the arrival rate,
// with a time-frame selector and a factual analysis of that time frame. Times in the feed are UTC.
import { useEffect, useMemo, useRef, useState } from 'react';
import { analyse, DEMAND_STATUSES, hasOwnRate, hasRatePeriods, periods, type AarSpec, type DemandAirport, type DemandAnalysis, type DemandPeriod, type DemandStatus } from '../../shared/aadc';
import type { FlightCat, Taf } from '../../shared/types';
import { refreshDemand } from '../api';
import { getAirport } from '../airports';
import type { AirportView } from '../derive';
import { useNow } from '../derive';
import { useT } from '../i18n';
import { aarSpecOf, HUBS, DEMAND_MAX, demandAirports, useLive, usePersist, type Lang, type Prefs } from '../store';
import { AirportFocusButton } from '../components/AirportFocusButton';
import { CatBadge, Disclosure, Drawer, Fresh, Icon, NavIcon, Panel, Seg, useFmt, useMedia } from '../ui';
import { GdpModel, useTiers } from './GdpModel';
import { activeUpdate, distanceTrial } from '../../shared/gdpPolicy';
import { GdpEval } from './GdpEval';
import { FieldPanel } from '../components/FieldPanel';
import { TmiPanel, useTmi } from '../components/Tmi';
import { CptPlans } from './CptPlans';
import { useShift } from '../shift/Provider';
import { CapacityCheck } from './CapacityCheck';
import { AarPeriods, AarPeriodsToggle, AarSingle, useOwnRateLabel } from './AarRates';
import { TimeField } from './TimeField';
import { traffic } from '../overview';
import { hh } from '../cpt';
import './demandUx.css';

interface DemandFeed {
  generatedAt: string;
  airports: Record<string, { ok: boolean; covered: boolean | null; error?: string; fetchedAt?: string; stale?: boolean; data?: DemandAirport }>;
  coverage: string[] | null;
  coverageError?: string;
  source: string;
}

const H = 3600_000;
const RANK: Record<FlightCat, number> = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
const pct = (x: number) => `${Math.round(x * 100)} %`;

/** The custom period: the times typed by hand (to the minute) while they still end within the last 6 h; before
 *  any is typed, or once they are older, the hours from the current hour kept from earlier versions. */
export function customBounds(at: [number, number] | undefined, rel: [number, number], now: number): [number, number] {
  const nowH = Math.floor(now / H) * H;
  if (at && Number.isFinite(at[0]) && Number.isFinite(at[1]) && at[1] > at[0] && at[1] > now - 6 * H) return at;
  return [nowH + rel[0] * H, nowH + rel[1] * H];
}

function frameBounds(frame: string, custom: [number, number], list: DemandPeriod[], now: number): [number, number] {
  const nowH = Math.floor(now / H) * H;
  if (frame === 'next3') return [nowH, nowH + 3 * H];
  if (frame === 'next6') return [nowH, nowH + 6 * H];
  if (frame === 'custom') return custom;
  if (!list.length) return [nowH, nowH + 6 * H];
  return [Date.parse(list[0].start), Date.parse(list[list.length - 1].start) + list[list.length - 1].minutes * 60_000];
}

/** Worst prevailing category and worst temporary group the TAF gives within [from, to). */
function tafIn(taf: Taf | null, from: number, to: number) {
  if (!taf) return null;
  if (Date.parse(taf.validTo) <= from) return { expired: true as const };
  let prev: { cat: FlightCat; at: string } | null = null;
  for (const s of taf.prevailing) {
    if (Date.parse(s.to) <= from || Date.parse(s.from) >= to || !s.cat.cat) continue;
    if (!prev || RANK[s.cat.cat] > RANK[prev.cat]) prev = { cat: s.cat.cat, at: new Date(Math.max(Date.parse(s.from), from)).toISOString() };
  }
  let temp: { cat: FlightCat; label: string; from: string; to: string } | null = null;
  for (const g of taf.groups) {
    if ((g.kind !== 'TEMPO' && g.kind !== 'PROB') || !g.cat.cat || Date.parse(g.to) <= from || Date.parse(g.from) >= to) continue;
    if (!temp || RANK[g.cat.cat] > RANK[temp.cat]) temp = { cat: g.cat.cat, label: g.kind === 'PROB' ? `PROB${g.prob}` : 'TEMPO', from: g.from, to: g.to };
  }
  return { expired: false as const, prev, temp, partial: Date.parse(taf.validTo) < to ? taf.validTo : null };
}

// ---------------------------------------------------------------- chart (FSM Bar Graph conventions)
// FSM User's Guide v13: Status tab colours, solid arrival bars, white AAR line, dashed white modelled rate,
// orange current-time line, 60-minute bins by default with 30- and 15-minute options, colour-by tabs.

export type ColorBy = 'status' | 'afix' | 'center';
/** Categorical slots for AFIX / Centers (fixed order, never cycled); "OTHER" is always neutral. */
const CAT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const OTHER_COL = '#d9d9d9';

export interface Series { key: string; label: string; color: string; cls?: string; get: (p: DemandPeriod) => number }

export function seriesFor(colorBy: ColorBy, d: DemandAirport, all: DemandPeriod[], t: (k: string) => string): Series[] {
  if (colorBy === 'status') return DEMAND_STATUSES.map(s => ({ key: s, label: t(`dc.st.${s}`), color: '', cls: `fsm-${s}`, get: (p: DemandPeriod) => p.status[s] }));
  const pick = (p: DemandPeriod) => (colorBy === 'afix' ? p.fix : p.center);
  const totals = new Map<string, number>();
  for (const p of all) for (const [k, v] of Object.entries(pick(p))) totals.set(k, (totals.get(k) ?? 0) + v);
  const names = colorBy === 'afix' ? d.fixes.filter(f => f !== 'OTHER' && (totals.get(f) ?? 0) > 0) : [...totals.entries()].filter(([k, v]) => k !== 'OTHER' && v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const top = names.slice(0, 7);
  const rest = new Set(names.slice(7));
  const series: Series[] = top.map((k, i) => ({ key: k, label: k, color: CAT[i], get: (p: DemandPeriod) => pick(p)[k] ?? 0 }));
  series.push({ key: 'OTHER', label: t('dc.otherGroup'), color: OTHER_COL, get: (p: DemandPeriod) => (pick(p).OTHER ?? 0) + [...rest].reduce((a, k) => a + (pick(p)[k] ?? 0), 0) });
  return series;
}

export function DemandChart({ list, series, frame, now, tz, onPick, picked, own, title, rateLabel, rateLegend, frameLegend }: {
  list: DemandPeriod[]; series: Series[]; frame: [number, number]; now: number; tz: string; onPick: (i: number | null) => void; picked: number | null;
  /** draw the period capacity (`cap`) as a dashed line: the user's rates, or the GDP program rate */
  own: boolean; title: string;
  /** label for the dashed rate line (default: "your rate") */
  rateLabel?: string; rateLegend?: string; frameLegend?: string;
}) {
  const t = useT();
  const yours = rateLabel ?? t('dc.yours');
  const f = useFmt();
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  const pinned = picked == null ? null : list[picked];
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(e => setW(Math.max(300, e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  if (!list.length) return <p className="empty">{t('noData')}</p>;
  const mins = list[0].minutes;
  // on a phone the margins shrink and the AAR label moves inside the plot, so the hours keep a readable width
  const narrow = w < 480;
  const HGT = 300, ML = narrow ? 30 : 54, MR = narrow ? 10 : 74, MT = 34, MB = 40;
  const iw = w - ML - MR, ih = HGT - MT - MB;
  const slot = iw / list.length;
  const bw = Math.max(3, Math.min(slot * (mins === 60 ? 0.72 : 0.8), 48));
  const maxV = Math.max(4, ...list.map(p => Math.max(p.total, p.cap ?? 0, p.faaCap ?? 0))) * 1.1;
  const step = maxV > 80 ? 20 : maxV > 40 ? 10 : maxV > 16 ? 5 : 2;
  const top = Math.ceil(maxV / step) * step;
  const y = (v: number) => MT + ih - (v / top) * ih;
  const xOf = (i: number) => ML + i * slot + slot / 2;
  const t0 = Date.parse(list[0].start), span = mins * 60_000;
  const xAt = (ms: number) => ML + ((ms - t0) / span) * slot;
  const hourLbl = (iso: string) => (f.mode === 'utc' ? `${iso.slice(11, 13)}Z` : f.time(iso, tz).slice(0, 2));
  const step2 = (get: (p: DemandPeriod) => number | null | undefined) => {
    let d = '';
    list.forEach((p, i) => {
      const v = get(p);
      if (v == null) return;
      const x0 = ML + i * slot, x1 = x0 + slot, yy = y(v);
      d += `${d && get(list[i - 1]) != null ? 'L' : 'M'}${x0},${yy}L${x1},${yy}`;
    });
    return d;
  };
  const aarPath = step2(p => p.faaCap);
  const modelPath = own ? step2(p => p.cap) : '';
  const lastFaa = [...list].reverse().find(p => p.faaCap != null)?.faaCap ?? null;
  const lastCap = [...list].reverse().find(p => p.cap != null)?.cap ?? null;
  const fx0 = Math.max(ML, xAt(frame[0])), fx1 = Math.min(ML + iw, xAt(frame[1]));
  const hv = hover ?? picked;
  const hp = hv != null ? list[hv] : null;
  // AAR / demand per hour above the plot (as in the FSM Time Line header, e.g. "48/52")
  const hourHeads = list.map((p, i) => ({ p, i })).filter(({ p }) => p.start.slice(14, 16) === '00');
  const hourTotals = (i: number) => list.slice(i, i + 60 / mins).reduce((a, p) => a + p.total, 0);
  const hourCap = (p: DemandPeriod) => (p.cap == null ? null : (p.cap * 60) / mins);
  // hour columns: consecutive bins of the same hour, shaded every other hour and ruled at each hour (heavier at midnight),
  // so 15- and 30-minute bins read as parts of their hour
  const bands: { h: number; i: number; n: number; start: string }[] = [];
  list.forEach((p, i) => {
    const h = Math.floor(Date.parse(p.start) / 3_600_000), b = bands[bands.length - 1];
    if (b && b.h === h) b.n++; else bands.push({ h, i, n: 1, start: p.start });
  });
  const isMidnight = (iso: string) => (f.mode === 'utc' ? iso.slice(11, 13) === '00' : hourLbl(iso) === '00');
  const colW = slot * (60 / mins);
  // labels of the hours and of the AAR/demand header: every hour when there is room, otherwise every 2nd, 3rd… so
  // that neighbours never run into each other (a "21Z" needs about 26 px, a "48/52" about 42 px)
  const xEvery = colW >= 34 ? 1 : Math.max(2, Math.ceil(26 / colW));
  const hEvery = colW >= 40 ? 1 : Math.ceil(Math.max(2, Math.ceil(42 / colW)) / xEvery) * xEvery;
  return (
    <div className="dchart" ref={ref}>
      <div className="d-ctitle">{title}</div>
      <svg width={w} height={HGT} viewBox={`0 0 ${w} ${HGT}`} role="group" aria-label={t('dc.chartLabel')}>
        <rect className="fsm-plot" x={ML} y={MT} width={iw} height={ih} />
        {bands.map(b => (b.h % 2 ? <rect key={'hb' + b.h} className="d-hband" x={ML + b.i * slot} y={MT} width={b.n * slot} height={ih} /> : null))}
        {fx1 > fx0 && <rect className="fsm-frame" x={fx0} y={MT} width={fx1 - fx0} height={ih} />}
        {fx1 > fx0 && <path className="fsm-bracket" d={`M${fx0},${MT - 4}L${fx0},${MT - 9}L${fx1},${MT - 9}L${fx1},${MT - 4}`} />}
        {Array.from({ length: top / step + 1 }, (_, k) => k * step).map(v => (
          <g key={v} className="d-grid">
            {v > 0 && <line x1={ML} x2={ML + iw} y1={y(v)} y2={y(v)} />}
            <text x={ML - 6} y={y(v) + 4}>{v}</text>
          </g>
        ))}
        {bands.slice(1).map(b => {
          const x = ML + b.i * slot;
          return <line key={'hs' + b.h} className={`d-hsep${isMidnight(b.start) ? ' day' : ''}`} x1={x} x2={x} y1={MT} y2={MT + ih + 6} />;
        })}
        {list.map((p, i) => {
          const x = xOf(i) - bw / 2;
          let acc = 0;
          return (
            <g key={p.start} className={`d-bar${picked === i ? ' picked' : ''}`}>
              {series.map(s => {
                const n = s.get(p);
                if (!n) return null;
                const v0 = acc, v1 = acc + n;
                acc = v1;
                return <rect key={s.key} className={`fsm-seg ${s.cls ?? ''}`} style={s.cls ? undefined : { fill: s.color }} x={x} y={y(v1)} width={bw} height={Math.max(0, y(v0) - y(v1))} />;
              })}
              {p.over > 0 && mins === 60 && <text className="d-over" x={xOf(i)} y={y(p.total) - 5}>+{Math.round(p.over)}</text>}
            </g>
          );
        })}
        {aarPath && <path className="fsm-aar-halo" d={aarPath} />}
        {aarPath && <path className="fsm-aar" d={aarPath} />}
        {modelPath && <path className="fsm-model-halo" d={modelPath} />}
        {modelPath && <path className="fsm-model" d={modelPath} />}
        {lastFaa != null && (narrow
          ? <text className="d-aar-l in" x={ML + iw - 4} y={y(lastFaa) - 5}>AAR {Math.round(lastFaa * 10) / 10}</text>
          : <text className="d-aar-l" x={ML + iw + 6} y={y(lastFaa) + 4}>AAR {Math.round(lastFaa * 10) / 10}</text>)}
        {own && lastCap != null && !narrow && <text className="d-aar-l model" x={ML + iw + 6} y={y(lastCap) + (Math.abs(lastCap - (lastFaa ?? -99)) * 60 / mins < 3 ? 16 : 4)}>{yours}</text>}
        {now >= t0 && now <= t0 + list.length * span && <line className="fsm-now" x1={xAt(now)} x2={xAt(now)} y1={MT} y2={MT + ih} />}
        {narrow ? <text className="fsm-head-k start" x={2} y={MT - 26}>{t('dc.headKey')}</text> : <text className="fsm-head-k" x={ML - 6} y={MT - 14}>{t('dc.headKey')}</text>}
        {hourHeads.map(({ p, i }) => {
          const tot = hourTotals(i), cap = hourCap(p);
          if (Number(p.start.slice(11, 13)) % hEvery) return null;
          return <text key={'h' + p.start} className={`fsm-head${cap != null && tot > cap ? ' over' : ''}`} x={ML + i * slot + (slot * 60) / mins / 2} y={MT - 14}>{cap != null ? Math.round(cap) : '—'}/{tot}</text>;
        })}
        {bands.map(b => {
          // label each hour in the middle of its column; every other hour when columns are narrow; a cut first or last hour only when there is room
          const lbl = hourLbl(b.start), midnight = isMidnight(b.start), wpx = b.n * slot;
          if (wpx < 18 && wpx < colW - 0.5) return null;   // a cut first or last hour without room
          if (Number(b.start.slice(11, 13)) % xEvery && !(midnight && xEvery <= 2)) return null;
          const cx = ML + b.i * slot + wpx / 2;
          return (
            <g key={'x' + b.h} className={`d-x${midnight ? ' day' : ''}`}>
              <text x={cx} y={MT + ih + 18}>{lbl}</text>
              {midnight && <text className="d-day" x={cx} y={MT + ih + 33}>{f.date(b.start, tz, { weekday: 'short', day: 'numeric' })}</text>}
            </g>
          );
        })}
        {list.map((p, i) => (
          <rect key={'hit' + p.start} className="d-hit" x={ML + i * slot} y={MT - 24} width={slot} height={ih + 24}
            role="button" tabIndex={i===(picked??0)?0:-1} aria-pressed={picked===i}
            aria-label={`${f.timeZ(p.start,tz)} · ${t('dc.demand')} ${p.total} · ${t('dc.capacity')} ${p.cap ?? '—'}`}
            onKeyDown={e=>{
              if (e.key==='Enter'||e.key===' ') {e.preventDefault();onPick(picked===i?null:i);return;}
              if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
              e.preventDefault(); setHover(null);
              const last=list.length-1;
              const n=e.key==='Home'?0:e.key==='End'?last:Math.min(last,Math.max(0,i+(e.key==='ArrowLeft'?-1:1)));
              e.currentTarget.ownerSVGElement?.querySelectorAll<SVGRectElement>('.d-hit')[n]?.focus();
              onPick(n);
            }}
            onPointerEnter={e => {if(e.pointerType==='mouse')setHover(i);}} onPointerLeave={() => setHover(null)} onClick={() => onPick(picked === i ? null : i)}>
            <title>{`${hourLbl(p.start)} — ${p.total} / ${p.cap != null ? Math.round(p.cap * 10) / 10 : '—'}`}</title>
          </rect>
        ))}
      </svg>
      {hp && hover!==null && (
        <div className="d-tip" style={{ left: Math.min(w - 220, Math.max(0, xOf(hv!) + 14)), top: 30 }} role="status">
          <b>{f.time(hp.start, tz)}–{f.time(new Date(Date.parse(hp.start) + hp.minutes * 60_000).toISOString(), tz)} {f.zone(hp.start, tz)}</b>
          <span>{t('dc.demand')}: <b>{hp.total}</b>{hp.faaCap != null && <> · AAR {Math.round(hp.faaCap * 10) / 10}</>}{own && hp.cap != null && <> · {yours} {Math.round(hp.cap * 10) / 10}</>}{hp.over > 0 && <span className="over"> · +{Math.round(hp.over * 10) / 10}</span>}</span>
          {series.filter(s => s.get(hp)).map(s => <span key={s.key}><i className={`sw ${s.cls ?? ''}`} style={s.cls ? undefined : { background: s.color }} />{s.label} {s.get(hp)}</span>)}
          <span className="muted small">{t(picked === hv ? 'dc.tipPicked' : 'dc.tipClick')}</span>
        </div>
      )}
      {picked!=null && pinned && <div className="dc-picked">
        <button type="button" className="icon-btn" aria-label={f.lang==='fr'?'Période précédente':'Previous interval'} disabled={!picked} onClick={()=>onPick(picked-1)}><Icon.back/></button>
        <span role="status"><b>{f.timeZ(pinned.start,tz)}</b> · {t('dc.demand')} <b>{pinned.total}</b> · {t('dc.capacity')} <b>{pinned.cap==null?'—':+pinned.cap.toFixed(2)}</b></span>
        <button type="button" className="icon-btn" aria-label={f.lang==='fr'?'Période suivante':'Next interval'} disabled={picked===list.length-1} onClick={()=>onPick(picked+1)}><Icon.chevron/></button>
        <button type="button" className="icon-btn" aria-label={t('close')} onClick={()=>onPick(null)}><Icon.x/></button>
      </div>}
      {pinned && <div className="dc-states dc-picked-summary">
        {own && <span>FAA · {pinned.faaCap ?? '—'}</span>}
        {series.filter(s=>s.get(pinned)).map(s=><span key={s.key}><i className={`sw ${s.cls ?? ''}`} style={s.cls ? undefined : {background:s.color}}/>{s.label} <b>{s.get(pinned)}</b></span>)}
      </div>}
      <div className="d-legend" aria-label={t('dc.legend')}>
        {series.map(s => <span key={s.key}><i className={`sw ${s.cls ?? ''}`} style={s.cls ? undefined : { background: s.color }} />{s.label}</span>)}
        <span><i className="sw-line" />{t('dc.aarLine')}</span>
        {own && <span><i className="sw-line dashed" />{rateLegend ?? t('dc.yourLine')}</span>}
        <span><i className="sw-now" />{t('dc.nowLine')}</span>
        <span><i className="sw-frame" />{frameLegend ?? t('dc.frameLegend')}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- analysis

function Analysis({ a, v, d, tz, lang, ownLabel }: { a: DemandAnalysis; v: AirportView | undefined; d: DemandAirport; tz: string; lang: Lang; ownLabel: string | null }) {
  const t = useT();
  const f = useFmt();
  const hh = (iso: string) => f.time(iso, tz);
  const taf = v ? tafIn(v.taf, Date.parse(a.from), Date.parse(a.to)) : null;
  const firmShare = a.firm.share;
  return (
    <section className="d-analysis" aria-label={t('dc.analysis')}>
      <h3>{t('dc.analysisFor', { a: f.timeDay(a.from, tz, null), b: f.timeDay(a.to, tz, a.from), z: f.zone(a.from, tz) })}</h3>
      <div className="d-kpis">
        <div className="d-kpi"><span className="eyebrow">{t('dc.demand')}</span><b>{a.demand}</b><small>{t('dc.arrivalsIn', { h: Number.isInteger(a.hours) ? a.hours : `${Math.floor(a.hours)}:${String(Math.round((a.hours % 1) * 60)).padStart(2, '0')}` })}</small></div>
        <div className="d-kpi"><span className="eyebrow">{t('dc.capacity')}</span><b>{a.capacity != null ? Math.round(a.capacity) : '—'}</b><small>{ownLabel ?? t('dc.faaRate')}</small></div>
        <div className={`d-kpi${a.utilisation != null && a.utilisation > 1 ? ' over' : ''}`}><span className="eyebrow">{t('dc.load')}</span><b>{a.utilisation != null ? pct(a.utilisation) : '—'}</b><small>{t('dc.ofCapacity')}</small></div>
        <div className={`d-kpi${a.overHours.length ? ' over' : ''}`}><span className="eyebrow">{t('dc.overHours')}</span><b>{a.overHours.length}</b><small>{a.excess ? t('dc.excess', { n: Math.round(a.excess) }) : t('dc.noExcess')}</small></div>
      </div>
      <ul className="d-points">
        {a.peak && <li>{t('dc.peak', { h: hh(a.peak.start), n: a.peak.total, c: a.peak.cap ?? '—' })}</li>}
        <li className={a.overHours.length ? 'warn' : ''}>
          {a.overHours.length
            ? t('dc.overList', { list: a.overHours.map(p => `${hh(p.start)} ${p.total}/${p.cap} (+${Math.round(p.over)})`).join(' · ') })
            : t('dc.noOver')}
        </li>
        {a.queue.max > 0 && (
          <li className="warn">{t('dc.queue', { q: Math.round(a.queue.max), h: hh(a.queue.at!), m: a.queue.clearMin ?? '—' })} {a.queue.endsWith > 0 ? t('dc.queueOpen', { q: Math.round(a.queue.endsWith) }) : t('dc.queueClears')} <span className="muted">{t('dc.queueNote')}</span></li>
        )}
        {firmShare != null && (
          <li>{t('dc.firm', { p: pct(firmShare), n: a.firm.notDeparted + a.firm.edct, e: a.firm.edct, d: a.firm.pastDept })} <b>{firmShare >= 0.6 ? t('dc.firmHigh') : firmShare >= 0.3 ? t('dc.firmMid') : t('dc.firmLow')}</b></li>
        )}
        <li>{t('dc.program', { c: d.control ?? '—' })}{a.firm.irregular ? ` · ${t('dc.irregular', { n: a.firm.irregular })}` : ''}</li>
        {a.fixes.length > 0 && <li>{t('dc.fixes')}: {a.fixes.map(x => `${x.name} ${pct(x.share)}`).join(' · ')}</li>}
        {a.centers.length > 0 && <li>{t('dc.centers')}: {a.centers.map(x => `${x.name} ${pct(x.share)}`).join(' · ')}</li>}
        {taf && !taf.expired && (taf.prev || taf.temp) && (
          <li>{t('dc.taf')}: {taf.prev && <>{t('dc.tafPrev')} <b className={`tc-${taf.prev.cat}`}>{taf.prev.cat}</b> {t('dc.since')} {hh(taf.prev.at)}</>}
            {taf.temp && <> · {taf.temp.label} <b className={`tc-${taf.temp.cat}`}>{taf.temp.cat}</b> {hh(taf.temp.from)}–{hh(taf.temp.to)}</>}
            {taf.partial && <span className="muted"> · {t('dc.tafEnds', { h: hh(taf.partial) })}</span>}
          </li>
        )}
        {v && (v.arr.length > 0) && <li>{t('dc.rwys', { l: v.atis?.letter ?? '?', a: v.arr.join(' '), d: v.dep.join(' ') || '—' })}</li>}
      </ul>
      <p className="small muted">{t('dc.noLimits')}</p>
    </section>
  );
}

// ---------------------------------------------------------------- overview mini charts

function Mini({ icao, d, now, on, onClick, spec, stale }: { stale: boolean; icao: string; d: DemandAirport; now: number; on: boolean; onClick: () => void; spec: AarSpec }) {
  const t = useT();
  const nowH = Math.floor(now / H) * H;
  const list = periods(d, 60, spec).filter(p => Date.parse(p.start) >= nowH).slice(0, 8);
  const a = analyse(d, nowH, nowH + 6 * H, spec);
  const max = Math.max(4, ...list.map(p => Math.max(p.total, p.cap ?? 0)));
  const W = 150, Hh = 40, bw = W / 8 - 3;
  const slots=d.buckets.map(b=>Date.parse(b.start)).filter(ms=>ms>=nowH && ms<nowH+6*H);
  const hasRates = a.capacity!=null && slots.length===24 && new Set(slots).size===24 && slots.every(ms=>ms%900000===0);
  return (
    <button className={`d-mini${on ? ' on' : ''}${a.overHours.length ? ' over' : ''}`} onClick={onClick} aria-pressed={on}>
      <span className="d-mini-h"><b>{icao}</b><span className="muted">{getAirport(icao)?.city ?? ''}</span></span>
      <svg width={W} height={Hh} viewBox={`0 0 ${W} ${Hh}`} preserveAspectRatio="none" aria-hidden className="m-svg">
        <rect className="fsm-plot" x={0} y={0} width={W} height={Hh} />
        {list.map((p, i) => {
          let acc = 0;
          const x = i * (W / 8) + 1.5;
          return (
            <g key={p.start}>
              {DEMAND_STATUSES.map(s => {
                const n = p.status[s];
                if (!n) return null;
                const y1 = Hh - ((acc + n) / max) * (Hh - 2), y0 = Hh - (acc / max) * (Hh - 2);
                acc += n;
                return <rect key={s} className={`fsm-seg fsm-${s}`} x={x} y={y1} width={bw} height={Math.max(0, y0 - y1)} />;
              })}
              {p.cap != null && <line className="m-cap" x1={x - 1.5} x2={x + bw + 1.5} y1={Hh - (p.cap / max) * (Hh - 2)} y2={Hh - (p.cap / max) * (Hh - 2)} />}
            </g>
          );
        })}
      </svg>
      <span className="d-mini-f">{stale ? <span className="src-warn">{t('stale')}</span> : !hasRates ? <span className="src-warn">{t('ov.gaps')}</span> : a.overHours.length ? <span className="over">{t('dc.miniOver', { n: a.overHours.length })}</span> : <span className="ok">{t('dc.miniOk')}</span>}{a.peak && hasRates && !stale && <span className="muted">{t('dc.miniPeak', { n: a.peak.total, c: a.peak.cap ?? '—' })}</span>}</span>
    </button>
  );
}

// ---------------------------------------------------------------- the Demand page's own airport list

/** Add or remove the airports that get a graph here; other pages keep the monitored list. Codes are checked against the AADC list. */
function DemandAirportsEditor({ shown, coverage, uncovered, onDone }: { shown: string[]; coverage: string[] | null; uncovered: string[]; onDone: () => void }) {
  const t = useT();
  const patch = usePersist(s => s.patchPrefs);
  const edited = usePersist(s => s.prefs.demandAirports != null);
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const set = (list: string[]) => { patch({ demandAirports: list }); setMsg(null); };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const code = q.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return setMsg(t('dc.badIcao'));
    if (shown.includes(code)) return setMsg(t('dc.already', { x: code }));
    if (shown.length >= DEMAND_MAX) return setMsg(t('dc.maxAp', { n: DEMAND_MAX }));
    if (coverage && !coverage.includes(code)) return setMsg(t('dc.notAadc', { x: code }));
    set([...shown, code]);
    patch({ demandSel: code });
    setQ('');
    refreshDemand();
  };
  const suggestions = (coverage ?? []).filter(c => !shown.includes(c)).sort();
  return (
    <div className="d-edit" role="group" aria-label={t('dc.editAp')}>
      <p className="small muted">{t('dc.editHint')}</p>
      <ul className="d-chips">
        {shown.map(i => (
          <li key={i} data-ap={i} className={uncovered.includes(i) ? 'off' : undefined}><b>{i}</b><span className="muted">{getAirport(i)?.city ?? ''}{uncovered.includes(i) ? ` · ${t('dc.noAadc')}` : ''}</span>
            <button className="icon-btn" onClick={() => set(shown.filter(x => x !== i))} aria-label={t('dc.remove', { x: i })} title={t('dc.remove', { x: i })}><Icon.x /></button></li>
        ))}
        {!shown.length && <li className="muted">{t('dc.noneShown')}</li>}
      </ul>
      <form className="d-add" onSubmit={add}>
        <input value={q} onChange={e => { setQ(e.target.value.toUpperCase()); setMsg(null); }} list="d-aadc-list" maxLength={4} autoCapitalize="characters" autoComplete="off" spellCheck={false}
          placeholder={t('dc.addPh')} aria-label={t('dc.addAp')} />
        <button className="btn btn-sm" type="submit" disabled={!q.trim()}><Icon.plus />{t('dc.add')}</button>
        <datalist id="d-aadc-list">{suggestions.map(c => <option key={c} value={c} />)}</datalist>
        <span className="d-edit-end">
          {edited && <button type="button" className="btn btn-sm btn-quiet" onClick={() => { patch({ demandAirports: undefined }); setMsg(null); }}>{t('dc.resetAp')}</button>}
          <button type="button" className="btn btn-sm" onClick={onDone}>{t('dc.doneAp')}</button>
        </span>
      </form>
      {msg && <p className="small src-warn" role="alert">{msg}</p>}
      {coverage && <p className="small muted">{t('dc.aadcCount', { n: coverage.length })}</p>}
    </div>
  );
}

// Compare complete, concurrent hours. UTC keeps the columns aligned across time zones.
// Inspecting a cell is local to this view and never changes saved plans or the analysis frame.
function CompareDemand({ feed, failed, ids, now, close }: {
  feed: DemandFeed; failed: boolean; ids: string[]; now: number; close: () => void;
}) {
  const { l, setCptAirport } = useShift();
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s=>s.prefs);
  const patch = usePersist(s=>s.patchPrefs);
  const width = useMedia('(max-width: 600px)') ? 3 : 6;
  const [page, setPage] = useState(0);
  const [selection, select] = useState('');
  const rows = ids.map(icao => {
    const entry=feed.airports[icao];
    const spec=aarSpecOf(prefs,icao);
    const a=traffic(entry,spec,now,failed);
    const stamp=Date.parse(entry?.fetchedAt ?? '');
    const missing=!entry?.ok || entry?.data?.icao!==icao;
    const old=a.stale || !Number.isFinite(stamp) || stamp>now+60000;
    return {icao,entry,spec,old,missing,periods:old || missing?[]:a.rows};
  });
  const start=Math.floor(now/H)*H;
  const last=Math.max(start,...rows.flatMap(r=>r.periods.map(p=>Date.parse(p.start))));
  const pages=Math.floor((last-start)/(width*H))+1;
  const current=Math.min(page,pages-1);
  const times=Array.from({length:width},(_,i)=>start+(current*width+i)*H);
  const cells=rows.map(row=>times.map(ms=>({
    id:row.icao+'-'+ms, ms, row, p:row.periods.find(p=>Date.parse(p.start)===ms)
  })));
  const available=cells.flat().filter(c=>!!c.p);
  const focus=available.find(c=>c.id===selection) ?? available.reduce<typeof available[number]|undefined>((best,c)=>
    !best || c.p!.over>best.p!.over ? c : best,undefined);
  const active=focus?.p;
  const detail=focus?.row.entry.data;
  const quarters=focus && detail ? periods(detail,15,focus.row.spec).filter(p=>Date.parse(p.start)>=focus.ms && Date.parse(p.start)<focus.ms+H) : [];
  const format=(n:number|null)=>n==null?'—':String(+n.toFixed(2));
  const delta=(n:number)=>n<.01?'<0.01':'+'+format(n);
  const heading=l('Demand / capacity','Demande / capacité');
  return <Drawer wide title={l('Compare airports','Comparer les aéroports')} onClose={close}>
    <div className="dc-compare">
      <div className="dc-compare-h">
        <b>{f.date(new Date(times[0]).toISOString(),'UTC')} · UTC</b>
        <button className="btn btn-sm" disabled={!current} onClick={()=>setPage(0)}>{l('Now','Maintenant')}</button>
        <button className="icon-btn" disabled={!current} aria-label={l('Earlier hours','Heures précédentes')} onClick={()=>setPage(current-1)}><Icon.back/></button>
        <button className="icon-btn" disabled={current===pages-1} aria-label={l('Later hours','Heures suivantes')} onClick={()=>setPage(current+1)}><Icon.chevron/></button>
      </div>
      <div className="dc-key"><b>{heading}</b><span>{l('+ Excess arrivals','+ Arrivées excédentaires')}</span></div>
      <table className="dc-matrix">
        <thead><tr><th scope="col">{l('ICAO','OACI')}</th>{times.map(ms=><th key={ms} scope="col">
          {new Date(ms).getUTCDate()!==new Date(times[0]).getUTCDate() && <small>+1 </small>}{hh(ms)}Z
        </th>)}</tr></thead>
        <tbody>{cells.map((line,i)=><tr key={rows[i].icao}>
          <th scope="row">{rows[i].icao}
            {rows[i].missing ? <small>{t('ov.missing')}</small> : rows[i].old ? <small>{t('stale')}</small> : hasOwnRate(rows[i].spec) && <small>{t('ov.own')}</small>}
          </th>
          {line.map(({id,ms,p,row})=><td key={id}>
            {!p ? <span>—</span> : <button type="button" className={p.over?'over':''} aria-pressed={focus?.id===id}
              aria-label={[row.icao,hh(ms)+'Z',t('dc.demand'),p.total,t('dc.capacity'),format(p.cap),p.over?delta(p.over):''].join(' ')}
              onClick={()=>select(id)}>
              <span>{p.total}<i>/</i>{format(p.cap)}</span>
              {p.over>0 && <b>{delta(p.over)}</b>}
            </button>}
          </td>)}
        </tr>)}</tbody>
      </table>
      {focus && active && <section key={focus.id} className="dc-inspect" aria-live="polite">
        <div className="dc-compare-h">
          <b>{focus.row.icao} · {hh(focus.ms)}–{hh(focus.ms+H)}Z</b>
          <button className="btn btn-sm" onClick={()=>{ setCptAirport('');patch({demandMode:'demand',demandSel:focus.row.icao});close(); }}>
            {l('View chart','Voir le graphique')} <Icon.chevron/>
          </button>
        </div>
        <div className="dc-quarters">
          {quarters.map(q=><div key={q.start}>
            <time>{hh(Date.parse(q.start))}Z</time><b>{q.total} <i>/</i> {format(q.cap)}</b>
          </div>)}
        </div>
        <div className="dc-states">{DEMAND_STATUSES.filter(k=>active.status[k]>0).map(k=><span key={k}><i className={'sw fsm-'+k}/>{t(`dc.stShort.${k}`)} <b>{active.status[k]}</b></span>)}</div>
        <div className="muted small">AADC · {hh(Date.parse(focus.row.entry.fetchedAt!))}Z · {l('FAA hourly capacity','Capacité horaire FAA')} {format(active.faaCap)}</div>
      </section>}
      <p className="small muted">{l('Select an hour for its 15-minute breakdown. Capacity includes your AAR overrides. Dashes mark unavailable or incomplete data.',
        'Sélectionnez une heure pour voir les tranches de 15 minutes. La capacité tient compte de vos AAR. Un tiret indique des données indisponibles ou incomplètes.')}</p>
    </div>
  </Drawer>;
}

// ---------------------------------------------------------------- view

type DisplayOptions = Partial<Pick<Prefs, 'demandMode' | 'demandGran' | 'demandFrame' | 'demandCustomAt' | 'demandColor'
  | 'capHours' | 'capWinter' | 'capRow'>>;

export function DemandView({ views, focusIcao }: { views: AirportView[]; focusIcao?: string }) {
  const {cptAirport: deskCpt, setCptAirport: setDeskCpt, l, open, focusImpact, ready} = useShift();
  const t = useT();
  const f = useFmt();
  const saved = usePersist(s => s.prefs);
  const save = usePersist(s => s.patchPrefs);
  // Keep the underlying dashboard's tabs, time frame and airport selections intact.
  // Explicit edits to the airport's AAR, CPT or GDP draft still use their existing stores.
  const [local, setLocal] = useState<DisplayOptions>({ demandMode: 'demand' });
  const prefs = focusIcao ? { ...saved, ...local } : saved;
  const patch = (change: DisplayOptions) => focusIcao ? setLocal(prev => ({ ...prev, ...change })) : save(change);
  const [focusCpt, setFocusCpt] = useState('');
  const cptAirport = focusIcao ? (focusCpt === focusIcao ? focusIcao : '') : deskCpt;
  const setCptAirport = focusIcao ? setFocusCpt : setDeskCpt;
  const panelId = focusIcao ? 'focus-demand' : 'demand';
  const feedState = useLive(s => s.feeds.demand);
  const feed = feedState.data as DemandFeed | null;
  const now = useNow(30_000);
  // Never let an AADC refresh move an open flight list onto a different hour.
  const [pick, rememberPick] = useState<{icao:string; start:string; minutes:number} | null>(null);
  const [editing, setEditing] = useState(false);
  const comparing=useLive(s=>s.ui.compareOpen && !s.ui.authRequired);
  const setUi=useLive(s=>s.setUi);
  const setComparing=(compareOpen:boolean)=>setUi({compareOpen});
  // the Demand page's own list (see demandAirports); airports not monitored elsewhere still get a graph
  const simple = prefs.experience === 'essential';
  const [settings, setSettings] = useState(false);
  const shown = focusIcao ? [focusIcao] : demandAirports(prefs);
  const covered = shown.filter(i => feed?.airports[i]?.ok && (!focusIcao || feed.airports[i].data?.icao === i));
  const notCovered = shown.filter(i => feed?.airports[i] && feed.airports[i].covered === false);
  const failed = shown.filter(i => feed && (feed.airports[i]
    ? !feed.airports[i].ok && feed.airports[i].covered !== false
    : !feedState.loading));
  const pending = shown.filter(i => feedState.loading && feed && !feed.airports[i]);
  // shown from the last list received, because the last retrieval failed (1.55)
  const kept = shown.filter(i => feed?.airports[i]?.ok && feed.airports[i].stale);
  // A deliberate airport selection can temporarily show a monitored station outside the saved chart list.
  const extra = !focusIcao && prefs.demandContext === prefs.demandSel && !shown.includes(prefs.demandSel) && views.some(v => v.icao === prefs.demandSel) && !!feed?.airports[prefs.demandSel]?.ok;
  const sel = extra ? prefs.demandSel : covered.find(i => i === prefs.demandSel) ?? covered[0] ?? null;
  const chartIds = extra ? [prefs.demandSel, ...covered] : covered;
  // The shared dashboard can suggest another CPT hub. Focus must never do so.
  const cptTarget = focusIcao ? (HUBS.includes(focusIcao) ? focusIcao : null)
    : sel && HUBS.includes(sel) ? sel : HUBS.includes(prefs.demandSel) ? prefs.demandSel : HUBS[0];
  const entry = sel ? feed?.airports[sel] : null;
  const scopes = useTiers();
  const policy = activeUpdate(scopes?.update, sel ?? '', now);
  const d = entry?.data ?? null;
  const tmi = useTmi(sel ?? '', d?.control);
  const tz = f.mode === 'utc' ? 'UTC' : getAirport(sel ?? '')?.tz ?? 'UTC';
  // the user's rates for this airport: one for all hours and/or by period (1.39)
  const spec = useMemo(() => aarSpecOf(prefs, sel), [sel, prefs.aarOverride, prefs.aarPlan]);
  const own = hasOwnRate(spec);
  const ownLabel = useOwnRateLabel(sel, now);
  const [aarOpen, setAarOpen] = useState(false);
  const list = useMemo(() => (d ? periods(d, prefs.demandGran, spec) : []), [d, prefs.demandGran, spec]);
  const colorBy = prefs.demandColor;
  const hourly = useMemo(() => (d ? periods(d, 60, spec) : []), [d, spec]);
  const custom = customBounds(prefs.demandCustomAt, prefs.demandCustom, now);
  const frame = frameBounds(prefs.demandFrame, custom, hourly, now);
  const a = useMemo(() => (d ? analyse(d, frame[0], frame[1], spec) : null), [d, frame[0], frame[1], spec]);
  useEffect(() => rememberPick(null), [sel, prefs.demandGran]);
  const index = pick && pick.icao===sel ? list.findIndex(p=>p.start===pick.start && p.minutes===pick.minutes) : -1;
  const picked = index<0 ? null : index;
  const setPicked = (i:number|null) => rememberPick(i!=null && list[i] && sel ? {icao:sel,start:list[i].start,minutes:list[i].minutes} : null);
  const pickedP = picked != null ? list[picked] : null;
  const flights = pickedP && d ? d.buckets.filter(b => Date.parse(b.start) >= Date.parse(pickedP.start) && Date.parse(b.start) < Date.parse(pickedP.start) + pickedP.minutes * 60_000).flatMap(b => b.flights).sort((x, y) => (x.etaIso ?? '').localeCompare(y.etaIso ?? '')) : [];
  const v = views.find(x => x.icao === sel);
  const frameRows = hourly.filter(p => Date.parse(p.start) >= frame[0] && Date.parse(p.start) < frame[1]);
  // eta A = arrived; etd A or E = airborne — matches the FAA's own per-bucket status counts (checked 2026-11-30)
  const statusOfFlight = (fl: { etd: string; eta: string }) => (fl.eta.startsWith('A') ? 'arrived' : /^[AE]/.test(fl.etd) ? 'active' : 'departing') as DemandStatus;
  const series = d ? seriesFor(colorBy, d, list, t) : [];
  const chartTitle = d && sel ? t('dc.chartTitle', { a: sel, d: f.date(hourly[0]?.start ?? new Date().toISOString(), tz, { day: '2-digit', month: 'short', year: 'numeric' }), u: d.updated ? `${f.time(d.updated, tz)}` : '—' }) : '';
  const comparison = !focusIcao && comparing && (feed && chartIds.length
    ? <CompareDemand feed={feed} failed={!!feedState.error} ids={extra ? [prefs.demandSel, ...shown] : shown} now={now} close={()=>setComparing(false)}/>
    : <Drawer wide title={l('Compare airports','Comparer les aéroports')} onClose={()=>setComparing(false)}>
        <p role="status">{feedState.loading ? t('loading') : !shown.length ? t('dc.noneShown') : failed.length || !feed ? t('dc.unreachable') : t('dc.none')}</p>
        <button className="btn" onClick={()=>refreshDemand(true)} disabled={feedState.loading}><Icon.refresh/>{t('ol.retrieve')}</button>
      </Drawer>);
  const impactLink = !focusIcao && ready && !prefs.hiddenSections.includes('shift') &&
    <button className="btn btn-sm" onClick={() => {
      const id = cptAirport || sel;
      if (id && HUBS.includes(id)) focusImpact(id);
      open('impact');
      save({view:'shift'});
    }}>{t('find.impact')}</button>;
  if (cptAirport) {
    const e = feed?.airports[cptAirport];
    const fresh = e?.ok && !e.stale && !feedState.error && !!e.fetchedAt &&
      now-Date.parse(e.fetchedAt)<600000 && now-Date.parse(e.fetchedAt)>=-60000;
    const data = fresh && e?.data?.icao===cptAirport ? e.data : null;
    const site = views.find(v=>v.icao===cptAirport);
    return <Panel id={panelId} title={t('dc.title')} actions={<>
      <button className="btn btn-sm" onClick={()=>setCptAirport('')}>← {l('Charts','Graphiques')}</button>
      {impactLink}
      <button className="btn btn-sm" onClick={()=>refreshDemand(true)} disabled={feedState.loading}><Icon.refresh />{t('ol.retrieve')}</button>
    </>}>
      {comparison}
      <CapacityCheck d={data} icao={cptAirport} v={site} now={now} tz="UTC" prefs={prefs} patch={patch}
        comparison={hours=><CptPlans key={cptAirport} locked={!!focusIcao} icao={cptAirport} d={data} fetched={e?.fetchedAt} hours={hours} now={now}/>} />
    </Panel>;
  }
  const unavailable = focusIcao
    ? l(`No arrival demand is available for ${focusIcao}.`, `Aucune donnée de demande à l’arrivée pour ${focusIcao}.`)
    : t('dc.none');
  return (
    <Panel id={panelId} title={t('dc.title')} actions={
      <>
        {impactLink}
        {!focusIcao && chartIds.length > 0 && <button type="button" className="btn btn-sm dc-compare-trigger" aria-haspopup="dialog" onClick={() => setComparing(true)}>
          <NavIcon.demand />{l('Compare airports', 'Comparer les aéroports')}
        </button>}
        {cptTarget && <button className="btn btn-sm" data-cpt-open onClick={()=>setCptAirport(cptTarget)}>{l('CPT plans','Plans CPT')}</button>}
        {d?.updated && <Fresh stale={Date.now() - Date.parse(d.updated) > 20 * 60_000
          || !!focusIcao && (!!feedState.error || !!entry?.stale || !entry?.fetchedAt || now - Date.parse(entry.fetchedAt) > 600000)}
          label={t('dc.updated', { t: f.time(d.updated, tz) })} />}
        {!focusIcao && <button className={`btn btn-sm${editing ? ' on' : ''}`} onClick={() => setEditing(e => !e)} aria-expanded={editing} data-edit-ap>{t('dc.editAp')}</button>}
        <button className={`btn btn-sm${feedState.loading ? ' spin' : ''}`} onClick={() => refreshDemand(true)} disabled={feedState.loading}><Icon.refresh />{t('ol.retrieve')}</button>
      </>
    }>
      {comparison}
      {feedState.error && <p className="note warn" role="alert">{feedState.error}</p>}
      {!focusIcao && editing && <DemandAirportsEditor shown={shown} coverage={feed?.coverage ?? null} uncovered={notCovered} onDone={() => setEditing(false)} />}
      {!shown.length && !editing && !extra && <p className="empty">{t('dc.noneShown')}</p>}
      {!!shown.length && !feed && feedState.loading && <p className="empty" role="status">{t('loading')}</p>}
      {focusIcao && !feed && !feedState.loading && <p className="empty" data-dc-empty="none">{unavailable}</p>}
      {(!!shown.length || extra) && feed && (
        <>
          {/* on the working tabs the charts shrink to a row of airport chips, so the work starts higher on the page */}
          {!focusIcao && sel && sel !== prefs.demandSel && <p role="status" className="note warn v2-switch">{t('v2.unavailable', { a: prefs.demandSel, b: sel })}</p>}
          {extra && <p className="small muted v2-switch">{t('v2.extra', { a: prefs.demandSel })}{entry?.stale && ' · ' + t('stale')}</p>}
          {!focusIcao && <div className={`d-minis${simple || prefs.demandMode !== 'demand' ? ' slim' : ''}`} data-minis={simple || prefs.demandMode !== 'demand' ? 'slim' : 'full'}>
            {chartIds.map(x => <Mini key={x} icao={x} d={feed.airports[x].data!} stale={!!(feedState.error || feed.airports[x].stale || !feed.airports[x].fetchedAt || now-Date.parse(feed.airports[x].fetchedAt!)>600000)} now={now} on={x === sel} spec={aarSpecOf(prefs, x)} onClick={() => save({ demandSel: x })} />)}
          </div>}
          {(notCovered.length > 0 || failed.length > 0 || pending.length > 0 || kept.length > 0) && (
            <p className="small muted d-cover">
              {kept.length > 0 && <span className="src-warn" data-dc-kept>{t('dc.kept', { x: kept.map(x => `${x} (${feed.airports[x].fetchedAt ? f.time(feed.airports[x].fetchedAt!, 'UTC') : '—'})`).join(', ') })} </span>}
              {notCovered.length > 0 && t('dc.notCovered', { x: notCovered.join(', ') })}
              {failed.length > 0 && <span className="src-warn"> {t('dc.failed', { x: failed.map(x => feed.airports[x]?.error ? `${x} (${feed.airports[x].error})` : x).join(', ') })}</span>}
              {pending.length > 0 && <span> {t('dc.fetching', { x: pending.join(', ') })}</span>}
            </p>
          )}
          {!covered.length && !extra && <p className="empty" data-dc-empty={failed.length ? 'failed' : pending.length ? 'pending' : 'none'}>
            {failed.length ? t('dc.unreachable') : pending.length ? t('loading') : unavailable}
          </p>}
          {d && sel && a && (
            <div className="d-main">
              <div className="d-head">
                <div className="d-title">
                  <b>{sel}</b>{!focusIcao && v && <AirportFocusButton icao={sel} compact />}<span>{getAirport(sel)?.name ?? ''}</span>
                  {v?.metar && <CatBadge cat={v.metar.cat.cat} small />}
                  <span className={`tag ${!tmi.conflict && /no gdp|none/i.test(d.control ?? '') ? 'tag-ok' : 'tag-warn'}`}>AADC · {d.control ?? '—'}</span>
                  {prefs.demandMode === 'demand' && policy && (sel === 'CYYZ' || distanceTrial(policy)) && (
                    <button type="button" className="btn btn-sm" data-open-scope onClick={() => patch({ demandMode: 'gdp' })}>
                      {sel === 'CYYZ' ? t('sc.openYz') : t('sc.openUl', { n: policy.ul.north })} →
                    </button>
                  )}
                </div>
                <span className="small muted">{t('dc.window', { a: f.timeDay(hourly[0]?.start, tz, null), b: f.timeDay(hourly.length ? new Date(Date.parse(hourly[hourly.length - 1].start) + H).toISOString() : null, tz, hourly[0]?.start), z: f.zone(hourly[0]?.start ?? new Date().toISOString(), tz) })}{d.cancelled ? ` · ${t('dc.cancelled', { n: d.cancelled })}` : ''}</span>
              </div>
              <TmiPanel icao={sel} control={d.control} />
              <FieldPanel icao={sel} v={v} />
              <div className="fsm-tabs d-mode" role="tablist" aria-label={t('gdp.mode')} onKeyDown={e=>{
                if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
                e.preventDefault();
                const tabs=Array.from(e.currentTarget.querySelectorAll('button'));
                const next=tabs.indexOf(e.target as HTMLButtonElement)+(e.key==='ArrowLeft'?-1:1);
                // Focus only. Enter or Space activates a tab, so draft work is preserved while exploring.
                tabs[e.key==='Home'?0:e.key==='End'?tabs.length-1:(next+tabs.length)%tabs.length].focus();
              }}>
                {(['demand', 'gdp', 'eval', 'check'] as const).map(m => (
                  <button key={m} role="tab" aria-selected={prefs.demandMode === m} className={prefs.demandMode === m ? 'on' : ''} onClick={() => patch({ demandMode: m })}>
                    {m==='demand'?<NavIcon.demand/>:m==='gdp'?<NavIcon.flightaware/>:m==='eval'?<NavIcon.shift/>:<NavIcon.ops/>}
                    {t(`gdp.tab.${m}`)}</button>
                ))}
              </div>
              {prefs.demandMode === 'gdp' && (
                <>
                  <div className="d-controls">
                    <Seg label={t('dc.gran')} small value={prefs.demandGran} onChange={x => patch({ demandGran: x })} options={[{ v: 60, label: '60 min' }, { v: 30, label: '30 min' }, { v: 15, label: '15 min' }]} />
                    {own && <span className="small muted" data-gdp-after>{hasRatePeriods(spec) ? t('gdp.afterYoursP') : t('gdp.afterYours', { n: spec.base ?? '' })}</span>}
                  </div>
                  <GdpModel icao={sel} d={d} tz={tz} now={now} spec={spec} gran={prefs.demandGran} />
                </>
              )}
              {prefs.demandMode === 'eval' && <GdpEval icao={sel} d={d} tz={tz} now={now} />}
              {prefs.demandMode === 'check' && <CapacityCheck icao={sel} d={d} v={v} now={now} tz={tz} prefs={prefs} patch={patch} focused={!!focusIcao} />}
              {prefs.demandMode === 'demand' && <>
              <div className="d-controls">
                <Seg label={t('dc.frame')} small value={prefs.demandFrame} onChange={x => patch({ demandFrame: x })} options={[
                  { v: 'next3', label: t('dc.next3') }, { v: 'next6', label: t('dc.next6') }, { v: 'all', label: t('dc.all') }, { v: 'custom', label: t('dc.custom') },
                ]} />
                {prefs.demandFrame === 'custom' && (
                  <span className="d-custom" data-dc-custom>
                    {/* typed by hand (HHMM, or DD/HHMM for another day), to the minute; a start after the end keeps the length */}
                    <TimeField id="dc-from" label={t('ge.from')} value={custom[0]} tz={tz} now={now}
                      onChange={a => patch({ demandCustomAt: [a, a < custom[1] ? custom[1] : a + (custom[1] - custom[0])] })} />
                    <TimeField id="dc-to" label={t('ge.toUntil')} value={custom[1]} tz={tz} now={now} end min={custom[0]} rollover={36}
                      onChange={b => patch({ demandCustomAt: [custom[0], b] })} />
                  </span>
                )}
                {simple && <button className="btn btn-sm" data-dc-options aria-expanded={settings} onClick={() => setSettings(!settings)}>
                  <Icon.gear />{t('v2.chart')} · {prefs.demandGran} min
                </button>}
                {simple && !settings && own && <span className="tag tag-warn">{ownLabel ?? t('ov.own')}</span>}
                {(!simple || settings) && <>
                <Seg label={t('dc.gran')} small value={prefs.demandGran} onChange={x => patch({ demandGran: x })} options={[{ v: 60, label: '60 min' }, { v: 30, label: '30 min' }, { v: 15, label: '15 min' }]} />
                <AarSingle icao={sel} d={d} />
                <AarPeriodsToggle icao={sel} open={aarOpen} onToggle={() => setAarOpen(o => !o)} now={now} />
                </>}
              </div>
              {aarOpen && (!simple || settings) && <AarPeriods icao={sel} d={d} tz={tz} now={now} />}
              {simple && a.overHours.length > 0 && <div className="v2-excess">
                <b>{t('ov.above')}{(entry?.stale || !!feedState.error || (entry?.fetchedAt && now - Date.parse(entry.fetchedAt) > 600000)) && ' · ' + t('stale')}</b>
                {a.overHours.map(p => <span key={p.start}>{f.timeZ(p.start, tz)} <b>+{p.over < .1 ? '<0.1' : +p.over.toFixed(1)}</b></span>)}
              </div>}
              <div className="d-body">
                <div className="d-chartbox">
                  {(!simple || settings || colorBy !== 'status') && <div className="fsm-tabs" role="tablist" aria-label={t('dc.colorBy')}>
                    {(['status', 'afix', 'center'] as ColorBy[]).map(c => (
                      <button key={c} role="tab" aria-selected={colorBy === c} className={colorBy === c ? 'on' : ''} onClick={() => patch({ demandColor: c })}>{t(`dc.tab.${c}`)}</button>
                    ))}
                  </div>}
                  <DemandChart list={list} series={series} frame={frame} now={now} tz={tz} onPick={setPicked} picked={picked} own={own} title={chartTitle} />
                  {pickedP && (
                    <div className="d-flights">
                      <div className="raw-h">
                        <h4>{t('dc.flightsIn', { a: f.time(pickedP.start, tz), b: f.time(new Date(Date.parse(pickedP.start) + pickedP.minutes * 60_000).toISOString(), tz), n: flights.length })}</h4>
                        <button className="icon-btn" onClick={() => setPicked(null)} aria-label={t('close')}><Icon.x /></button>
                      </div>
                      <div className="scroll">
                        <table className="xwtab d-ftab">
                          <thead><tr><th>ETA</th><th>{t('dc.flight')}</th><th>{t('dc.type')}</th><th>{t('dc.origin')}</th><th>ETD</th><th>{t('dc.status')}</th></tr></thead>
                          <tbody>
                            {flights.map((fl, i) => (
                              <tr key={fl.acid + i}>
                                <td className="mono">{fl.eta}</td><td className="mono"><b>{fl.acid}</b></td><td className="mono">{fl.type}</td><td className="mono">{fl.origin}</td><td className="mono">{fl.etd}</td>
                                <td><i className={`sw fsm-${statusOfFlight(fl)}`} />{statusOfFlight(fl) === 'departing' ? t('dc.st.notDepartedGeneric') : t(`dc.st.${statusOfFlight(fl)}`)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="small muted">{t('dc.prefixes')}</p>
                    </div>
                  )}
                </div>
                <Analysis a={a} v={v} d={d} tz={tz} lang={prefs.lang} ownLabel={ownLabel} />
              </div>
              <Disclosure summary={<>{t('dc.table')} ({frameRows.length})</>}>
                <div className="scroll">
                  <table className="xwtab d-htab">
                    <thead><tr><th>{t('dc.hour')}</th><th className="num">{t('dc.demand')}</th>{DEMAND_STATUSES.map(s => <th key={s} className="num"><i className={`sw fsm-${s}`} />{t(`dc.stShort.${s}`)}</th>)}<th className="num">AAR</th><th className="num">Δ</th></tr></thead>
                    <tbody>
                      {frameRows.map(p => (
                        <tr key={p.start} className={p.over > 0 ? 'over' : ''}>
                          <td className="mono">{f.timeDay(p.start, tz, new Date(now).toISOString())}</td>
                          <td className="num"><b>{p.total}</b></td>
                          {DEMAND_STATUSES.map(s => <td key={s} className={p.status[s] ? 'num' : 'num zero'}>{p.status[s] || 0}</td>)}
                          <td className="num">{p.cap != null ? Math.round(p.cap * 10) / 10 : '—'}</td>
                          <td className={`num${p.over > 0 ? ' over' : ''}`}>{p.cap != null ? (() => { const x = Math.round((p.total - p.cap) * 10) / 10; return x > 0 ? `+${x}` : x; })() : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
              </>}
              <Disclosure summary={t('dc.about')}>
                <div className="small">
                  <p>{t('dc.aboutText')}</p>
                  <p>{t('dc.aboutFsm')}</p>
                  <p>{t('dc.aboutAar')}</p>
                  <p><a href="https://www.fly.faa.gov/aadc/" target="_blank" rel="noreferrer">fly.faa.gov/aadc</a> · {t('retrieved')} {entry?.fetchedAt ? f.timeDay(entry.fetchedAt, tz, null) : '—'}{entry?.stale ? ` · ${t('stale')}` : ''}</p>
                </div>
              </Disclosure>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
