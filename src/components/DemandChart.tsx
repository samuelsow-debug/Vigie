// Shared by the airport summary, the full demand panel and the FSM GDP model.
import { useEffect, useRef, useState } from 'react';
import { DEMAND_STATUSES, type DemandAirport, type DemandPeriod, type DemandStatus } from '../../shared/aadc';
import { useT } from '../i18n';
import { usePersist, type Prefs } from '../store';
import { Icon, Seg, useFmt } from '../ui';
import './demandChart.css';

export type ColorBy = 'status' | 'afix' | 'center';
/** Categorical slots for AFIX / Centers (fixed order, never cycled); "OTHER" is always neutral. */
const CAT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const OTHER_COL = '#d9d9d9';

export interface Series { key: string; label: string; color: string; cls?: string; get: (p: DemandPeriod) => number }

type ChartStyle = Prefs['demandStyle'];
// Bottom to top. Keep the FSM model palette independent from the arrival chart preference.
const AADC_ORDER: DemandStatus[] = ['arrived', 'active', 'irregular', 'edct', 'departing', 'pastDept'];
export const statusOrder = (style: ChartStyle) => style === 'aadc' ? AADC_ORDER : DEMAND_STATUSES;

export function statusSeries(style: ChartStyle, t: (k: string) => string): Series[] {
  return statusOrder(style).map(s => ({
    key: s, color: '', cls: 'fsm-' + s, get: p => p.status[s],
    label: t((style === 'aadc' && s !== 'arrived' && s !== 'active' ? 'dc.aadc.' : 'dc.st.') + s),
  }));
}

export function seriesFor(colorBy: ColorBy, d: DemandAirport, all: DemandPeriod[], t: (k: string) => string, style: ChartStyle = 'fsm'): Series[] {
  if (colorBy === 'status') return statusSeries(style, t);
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

export function DemandChart({ list, series, frame, now, tz, onPick, picked, own, title, rateLabel, rateLegend, frameLegend, style, compact = false }: {
  /** Without a switch the GDP model always uses FSM. The summary spans its fixed six-hour frame. */
  style?: ChartStyle; compact?: boolean;
  list: DemandPeriod[]; series: Series[]; frame: [number, number]; now: number; tz: string; onPick: (i: number | null) => void; picked: number | null;
  /** draw the period capacity (`cap`) as a dashed line: the user's rates, or the GDP program rate */
  own: boolean; title: string;
  /** label for the dashed rate line (default: "your rate") */
  rateLabel?: string; rateLegend?: string; frameLegend?: string;
}) {
  const t = useT();
  const setPref = usePersist(s => s.setPref);
  const aadc = style === 'aadc';
  const yours = rateLabel ?? t('dc.yours');
  const f = useFmt();
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  const pinned = picked == null ? null : list[picked];
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(e => setW(Math.max(220, Math.floor(e[0].contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [!!list.length]);
  if (!list.length) return <p className="empty">{t('noData')}</p>;
  const mins = list[0].minutes;
  // Never collapse a missing period into the neighbouring column. Position bars, rate steps
  // and the clock against the same time scale. Only real periods are selectable.
  const span = mins * 60_000;
  // faaCap is scaled to the bin. AAR labels must still report the hourly rate.
  const aar = (v: number) => +(v * 60 / mins).toFixed(1);
  const t0 = compact ? frame[0] : Date.parse(list[0].start);
  const end = compact ? frame[1] : Date.parse(list[list.length - 1].start) + span;
  const count = Math.round((end - t0) / span);
  const positions = list.map(p => Math.round((Date.parse(p.start) - t0) / span));
  const present = new Set(positions);
  const narrow = w < 480 || compact;
  const HGT = compact ? 162 : 300;
  const ML = narrow ? 26 : aadc ? 36 : 54, MR = narrow ? 6 : 74;
  const MT = aadc ? (compact ? 7 : 17) : 34, MB = compact ? 24 : 40;
  const iw = w - ML - MR, ih = HGT - MT - MB;
  const slot = iw / count;
  const bw = Math.max(1, Math.min(slot * (aadc ? .74 : mins === 60 ? .72 : .8), 48));
  const maxV = Math.max(4, ...list.map(p => Math.max(p.total, p.cap ?? 0, p.faaCap ?? 0))) * (compact ? 1.18 : 1.1);
  const step = (maxV > 80 ? 20 : maxV > 40 ? 10 : maxV > 16 ? 5 : 2) * (compact ? 2 : 1);
  const top = Math.ceil(maxV / step) * step;
  const y = (v: number) => MT + ih - (v / top) * ih;
  const xOf = (i: number) => ML + (positions[i] + 0.5) * slot;
  const xAt = (ms: number) => ML + ((ms - t0) / span) * slot;
  const hourLbl = (iso: string) => {
    if (f.mode === 'utc') return iso.slice(11, 13) + 'Z';
    const time = f.time(iso, tz);
    return time.endsWith(':00') ? time.slice(0, 2) : time;
  };
  const step2 = (get: (p: DemandPeriod) => number | null) => {
    let d = '';
    list.forEach((p, i) => {
      const v = get(p);
      if (v == null) return;
      const x0 = ML + positions[i] * slot, x1 = x0 + slot, yy = y(v);
      const connected = i > 0 && positions[i] === positions[i-1] + 1 && get(list[i-1]) != null;
      d += (connected ? 'L' : 'M') + x0 + ',' + yy + 'L' + x1 + ',' + yy;
    });
    return d;
  };
  const aarPath = step2(p => p.faaCap);
  const modelPath = own ? step2(p => p.cap) : '';
  const lastFaa = list.at(-1)?.faaCap ?? null;
  const lastCap = list.at(-1)?.cap ?? null;
  const fx0 = Math.max(ML, xAt(frame[0])), fx1 = Math.min(ML + iw, xAt(frame[1]));
  const hv = hover ?? picked;
  const hp = hv != null ? list[hv] : null;
  // AAR / demand per hour above the plot (as in the FSM Time Line header, e.g. "48/52")
  const hourHeads = list.map((p, i) => ({ p, i })).filter(({ p }) => p.start.slice(14, 16) === '00');
  const hourTotals = (i: number) => {
    const n = 60 / mins;
    if (positions[i + n - 1] !== positions[i] + n - 1) return null;
    return list.slice(i, i + n).reduce((a, p) => a + p.total, 0);
  };
  const hourCap = (p: DemandPeriod) => (p.cap == null ? null : (p.cap * 60) / mins);
  const bands: { h: number; i: number; n: number; start: string }[] = [];
  const gaps: number[] = [];
  for (let i = 0; i < count; i++) {
    const ms = t0 + i * span;
    const h = Math.floor(ms / 3_600_000), b = bands[bands.length - 1];
    if (b && b.h === h) b.n++; else bands.push({ h, i, n: 1, start: new Date(ms).toISOString() });
    if (!present.has(i)) gaps.push(i);
  }
  const isMidnight = (iso: string) => f.mode === 'utc' ? iso.slice(11, 13) === '00' : f.time(iso, tz) === '00:00';
  const colW = slot * (60 / mins);
  // labels of the hours and of the AAR/demand header: every hour when there is room, otherwise every 2nd, 3rd… so
  // that neighbours never run into each other (a "21Z" needs about 26 px, a "48/52" about 42 px)
  const labelWidth = hourLbl(list[0].start).length > 3 ? 36 : 26;
  const xEvery = aadc ? Math.ceil(labelWidth / colW) : colW >= 40 ? 1 : Math.max(2, Math.ceil(42 / colW));
  const visibleSeries = compact ? series.filter(s => list.some(p => s.get(p))) : series;
  const legend = <div className="d-legend" aria-label={t('dc.legend')}>
    {(aadc && visibleSeries[0]?.cls ? [...visibleSeries].reverse() : visibleSeries).map(s => (
      <span key={s.key} title={s.label}><i className={'sw ' + (s.cls ?? '')} style={s.cls ? undefined : { background: s.color }} />
        {compact && !(aadc && s.key === 'departing') ? t(`dc.stShort.${s.key}`) : s.label}</span>
    ))}
    <span><i className="sw-line" />{t('dc.aarLine')}{mins < 60 && ' · ' + mins + ' min'}</span>
    {own && <span><i className="sw-line dashed" />{rateLegend ?? t(aadc || compact ? 'dc.yours' : 'dc.yourLine')}</span>}
    <span><i className="sw-now" />{t('dc.nowLine')}</span>
    {!compact && <span><i className="sw-frame" />{frameLegend ?? t('dc.frameLegend')}</span>}
  </div>;
  const showTotals = slot >= (list.some(p => p.total >= 100) ? 22 : 14);
  const tipX = hv == null || !hp ? 0 : xOf(hv);
  const tipLeft = tipX > w / 2 ? Math.max(0, tipX - 214) : Math.min(w - 200, tipX + 14);
  return (
    <div className={'dchart' + (compact ? ' dchart-compact' : '')} data-chart-style={style ?? 'fsm'} ref={ref}>
      <div className="d-chart-titlebar">
        <div className="d-ctitle">{title}</div>
        {style && <Seg small label={t('dc.presentation')} value={style} onChange={v => setPref('demandStyle', v)}
          options={[{v: 'aadc', label: 'AADC'}, {v: 'fsm', label: 'FSM'}]} />}
      </div>
      {aadc && !compact && legend}
      <div className="d-plot">
        <svg width={w} height={HGT} viewBox={`0 0 ${w} ${HGT}`} role="group" aria-label={t('dc.chartLabel')}>
          <rect className="fsm-plot" x={ML} y={MT} width={iw} height={ih} />
          {bands.map(b => (b.h % 2 ? <rect key={'hb' + b.h} className="d-hband" x={ML + b.i * slot} y={MT} width={b.n * slot} height={ih} /> : null))}
          {!compact && fx1 > fx0 && <rect className="fsm-frame" x={fx0} y={MT} width={fx1 - fx0} height={ih} />}
          {!compact && fx1 > fx0 && <path className="fsm-bracket" d={`M${fx0},${MT - 4}L${fx0},${MT - 9}L${fx1},${MT - 9}L${fx1},${MT - 4}`} />}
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
          {gaps.map(i => {
            const at = new Date(t0 + i * span).toISOString();
            return <g key={at} className="d-gap" role="img" aria-label={f.timeZ(at, tz) + ' · ' + t('ov.missing')}>
              <rect x={ML + i * slot} y={MT} width={slot} height={ih}/>
              {slot > 12 && <text x={ML + (i + .5) * slot} y={y(top / 2)}>—</text>}
            </g>;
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
                {!aadc && p.over > 0 && mins === 60 && <text className="d-over" x={xOf(i)} y={y(p.total) - 5}>+{Math.round(p.over)}</text>}
              </g>
            );
          })}
          {aarPath && <path className="fsm-aar-halo" d={aarPath} />}
          {aarPath && <path className="fsm-aar" d={aarPath} />}
          {modelPath && <path className="fsm-model-halo" d={modelPath} />}
          {modelPath && <path className="fsm-model" d={modelPath} />}
          {!compact && lastFaa != null && (!aadc || !narrow) && (narrow
            ? <text className="d-aar-l in" x={ML + iw - 4} y={y(lastFaa) - 5}>AAR {aar(lastFaa)}</text>
            : <text className="d-aar-l" x={ML + iw + 6} y={y(lastFaa) + 4}>AAR {aar(lastFaa)}</text>)}
          {own && lastCap != null && !narrow && <text className="d-aar-l model" x={ML + iw + 6} y={y(lastCap) + (Math.abs(lastCap - (lastFaa ?? -99)) * 60 / mins < 3 ? 16 : 4)}>{yours}</text>}
          {now >= t0 && now < end && <line className="fsm-now" x1={xAt(now)} x2={xAt(now)} y1={MT} y2={MT + ih} />}
          {aadc && list.map((p, i) => {
            if (!showTotals && hv !== i) return null;
            const above = y(p.total) - 5;
            // Move the total above a nearby rate so the line stays legible.
            const labelY = [p.faaCap, p.cap].reduce<number>((pos, rate) =>
              rate != null && y(rate) < pos + 6 && y(rate) > pos - 13 ? y(rate) - 6 : pos, above);
            return <text key={p.start} className={'d-total' + (p.over ? ' over' : '') + (slot < 18 ? ' small' : '')} x={xOf(i)} y={Math.max(12, labelY)}>{p.total}</text>;
          })}
          {!aadc && (narrow ? <text className="fsm-head-k start" x={2} y={MT - 26}>{t('dc.headKey')}</text> : <text className="fsm-head-k" x={ML - 6} y={MT - 14}>{t('dc.headKey')}</text>)}
          {!aadc && hourHeads.map(({ p, i }) => {
            const tot = hourTotals(i), cap = hourCap(p);
            if (tot == null || Number(p.start.slice(11, 13)) % xEvery) return null;
            return <text key={'h' + p.start} className={`fsm-head${cap != null && tot > cap ? ' over' : ''}`} x={ML + positions[i] * slot + (slot * 60) / mins / 2} y={MT - 14}>{cap != null ? Math.round(cap) : '—'}/{tot}</text>;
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
                {!compact && midnight && <text className="d-day" x={cx} y={MT + ih + 33}>{f.date(b.start, tz, { weekday: 'short', day: 'numeric' })}</text>}
              </g>
            );
          })}
          {list.map((p, i) => (
            <rect key={'hit' + p.start} className="d-hit" x={ML + positions[i] * slot} y={aadc ? 0 : MT - 24} width={slot} height={ih + (aadc ? MT : 24)}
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
              <title>{`${f.timeZ(p.start, tz)} — ${p.total} / ${p.cap != null ? Math.round(p.cap * 10) / 10 : '—'}`}</title>
            </rect>
          ))}
        </svg>
        {hp && hover!==null && (
          <div className="d-tip" style={{ left: tipLeft, top: w < 420 ? '100%' : 26 }} role="status">
            <b>{f.time(hp.start, tz)}–{f.time(new Date(Date.parse(hp.start) + hp.minutes * 60_000).toISOString(), tz)} {f.zone(hp.start, tz)}</b>
            <span>{t('dc.demand')} <b>{hp.total}</b>
              {mins < 60 && hp.cap != null && <> · {t('dc.capacity')} {+hp.cap.toFixed(2)}</>}
              {hp.faaCap != null && <> · AAR {aar(hp.faaCap)}</>}
              {own && hp.cap != null && <> · {yours} {aar(hp.cap)}</>}
              {hp.over > 0 && <span className="over"> · +{+hp.over.toFixed(2)}</span>}
            </span>
            {series.filter(s => s.get(hp)).map(s => <span key={s.key}><i className={`sw ${s.cls ?? ''}`} style={s.cls ? undefined : { background: s.color }} />{s.label} {s.get(hp)}</span>)}
            {(!compact || hv !== picked) && <span className="muted small">{t(compact ? 'dc.pin' : picked === hv ? 'dc.tipPicked' : 'dc.tipClick')}</span>}
          </div>
        )}
      </div>
      {picked!=null && pinned && <div className="dc-picked">
        <button type="button" className="icon-btn" aria-label={f.lang==='fr'?'Période précédente':'Previous interval'} disabled={!picked} onClick={()=>onPick(picked-1)}><Icon.back/></button>
        <span role="status"><b>{f.timeZ(pinned.start,tz)}</b> · {t('dc.demand')} <b>{pinned.total}</b> · {t('dc.capacity')} <b>{pinned.cap==null?'—':+pinned.cap.toFixed(2)}</b></span>
        <button type="button" className="icon-btn" aria-label={f.lang==='fr'?'Période suivante':'Next interval'} disabled={picked===list.length-1} onClick={()=>onPick(picked+1)}><Icon.chevron/></button>
        <button type="button" className="icon-btn" aria-label={t('close')} onClick={()=>onPick(null)}><Icon.x/></button>
      </div>}
      {pinned && <div className="dc-states dc-picked-summary">
        {(own || mins < 60) && <span>FAA · AAR {pinned.faaCap == null ? '—' : aar(pinned.faaCap)}</span>}
        {series.filter(s=>s.get(pinned)).map(s=><span key={s.key}><i className={`sw ${s.cls ?? ''}`} style={s.cls ? undefined : {background:s.color}}/>{s.label} <b>{s.get(pinned)}</b></span>)}
      </div>}
      {(!aadc || compact) && legend}
    </div>
  );
}
