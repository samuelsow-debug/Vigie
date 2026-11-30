// Demand & capacity: FAA AADC arrival demand per hour (stacked by flight status) against the arrival rate,
// with a time-frame selector and a factual analysis of that time frame. Times in the feed are UTC.
import { useEffect, useMemo, useRef, useState } from 'react';
import { analyse, DEMAND_STATUSES, periods, type DemandAirport, type DemandAnalysis, type DemandPeriod, type DemandStatus } from '../../shared/aadc';
import type { FlightCat, Taf } from '../../shared/types';
import { refreshDemand } from '../api';
import { getAirport } from '../airports';
import type { AirportView } from '../derive';
import { useNow } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist, type Lang } from '../store';
import { CatBadge, Disclosure, Fresh, Icon, Panel, Seg, useFmt } from '../ui';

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

function frameBounds(frame: string, custom: [number, number], list: DemandPeriod[], now: number): [number, number] {
  const nowH = Math.floor(now / H) * H;
  if (frame === 'next3') return [nowH, nowH + 3 * H];
  if (frame === 'next6') return [nowH, nowH + 6 * H];
  if (frame === 'custom') return [nowH + custom[0] * H, nowH + custom[1] * H];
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

// ---------------------------------------------------------------- chart

function DemandChart({ list, frame, now, tz, onPick, picked, lang }: {
  list: DemandPeriod[]; frame: [number, number]; now: number; tz: string; onPick: (i: number | null) => void; picked: number | null; lang: Lang;
}) {
  const t = useT();
  const f = useFmt();
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(760);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(e => setW(Math.max(300, e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  if (!list.length) return <p className="empty">{t('noData')}</p>;
  const HGT = 280, ML = 40, MR = 46, MT = 26, MB = 40;
  const iw = w - ML - MR, ih = HGT - MT - MB;
  const slot = iw / list.length;
  const bw = Math.max(3, Math.min(slot * (list[0].minutes === 15 ? 0.78 : 0.7), 46));
  const maxV = Math.max(4, ...list.map(p => Math.max(p.total, p.cap ?? 0))) * 1.12;
  const step = maxV > 80 ? 20 : maxV > 40 ? 10 : maxV > 16 ? 5 : 2;
  const top = Math.ceil(maxV / step) * step;
  const y = (v: number) => MT + ih - (v / top) * ih;
  const xOf = (i: number) => ML + i * slot + slot / 2;
  const t0 = Date.parse(list[0].start), span = list[0].minutes * 60_000;
  const xAt = (ms: number) => ML + ((ms - t0) / span) * slot;
  const inFrame = (p: DemandPeriod) => Date.parse(p.start) >= frame[0] && Date.parse(p.start) < frame[1];
  const hourLbl = (iso: string) => (f.mode === 'utc' ? `${iso.slice(11, 13)}Z` : f.time(iso, tz).slice(0, 2));
  // AAR step line
  let aarPath = '';
  list.forEach((p, i) => {
    if (p.cap == null) return;
    const x0 = ML + i * slot, x1 = x0 + slot, yy = y(p.cap);
    aarPath += `${aarPath && list[i - 1]?.cap != null ? 'L' : 'M'}${x0},${yy}L${x1},${yy}`;
  });
  const lastCap = [...list].reverse().find(p => p.cap != null)?.cap ?? null;
  const fx0 = Math.max(ML, xAt(frame[0])), fx1 = Math.min(ML + iw, xAt(frame[1]));
  const hv = hover ?? picked;
  const hp = hv != null ? list[hv] : null;
  const roundTop = (x: number, yy: number, ww: number, hh: number, r: number) => {
    const rr = Math.min(r, hh, ww / 2);
    return `M${x},${yy + hh}L${x},${yy + rr}Q${x},${yy} ${x + rr},${yy}L${x + ww - rr},${yy}Q${x + ww},${yy} ${x + ww},${yy + rr}L${x + ww},${yy + hh}Z`;
  };
  return (
    <div className="dchart" ref={ref}>
      <svg width={w} height={HGT} role="img" aria-label={t('dc.chartLabel')}>
        {fx1 > fx0 && <rect className="d-frame" x={fx0} y={MT - 18} width={fx1 - fx0} height={ih + 18} rx={6} />}
        {Array.from({ length: top / step + 1 }, (_, k) => k * step).map(v => (
          <g key={v} className="d-grid">
            <line x1={ML} x2={ML + iw} y1={y(v)} y2={y(v)} />
            <text x={ML - 6} y={y(v) + 4}>{v}</text>
          </g>
        ))}
        {list.map((p, i) => {
          const x = xOf(i) - bw / 2;
          let acc = 0;
          const segs = DEMAND_STATUSES.filter(s => p.status[s] > 0);
          const dim = !inFrame(p);
          return (
            <g key={p.start} className={`d-bar${dim ? ' dim' : ''}${picked === i ? ' picked' : ''}`}>
              {segs.map((s, k) => {
                const v0 = acc, v1 = acc + p.status[s];
                acc = v1;
                const yy = y(v1), hh = Math.max(0, y(v0) - y(v1) - (k > 0 ? 2 : 0));
                return k === segs.length - 1
                  ? <path key={s} className={`d-${s}`} d={roundTop(x, yy, bw, hh, 4)} />
                  : <rect key={s} className={`d-${s}`} x={x} y={yy} width={bw} height={hh} />;
              })}
              {p.over > 0 && !dim && list[0].minutes === 60 && <text className="d-over" x={xOf(i)} y={y(p.total) - 6}>▲{Math.round(p.over)}</text>}
            </g>
          );
        })}
        {aarPath && <path className="d-aar" d={aarPath} />}
        {lastCap != null && <text className="d-aar-l" x={ML + iw + 6} y={y(lastCap) + 4}>AAR {Number.isInteger(lastCap) ? lastCap : lastCap.toFixed(1)}</text>}
        {now >= t0 && now <= t0 + list.length * span && <line className="d-now" x1={xAt(now)} x2={xAt(now)} y1={MT - 14} y2={MT + ih} />}
        {list.map((p, i) => {
          const isHour = p.start.slice(14, 16) === '00';
          if (!isHour) return null;
          const lbl = hourLbl(p.start);
          const midnight = f.mode === 'utc' ? p.start.slice(11, 13) === '00' : lbl === '00';
          const every = slot * (60 / p.minutes) < 34 ? 2 : 1;
          if (Number(p.start.slice(11, 13)) % every && !midnight) return null;
          return (
            <g key={'x' + p.start} className="d-x">
              <text x={ML + i * slot + (p.minutes === 15 ? 0 : slot / 2)} y={MT + ih + 16}>{lbl}</text>
              {midnight && <text className="d-day" x={ML + i * slot + (p.minutes === 15 ? 0 : slot / 2)} y={MT + ih + 32}>{f.date(p.start, tz, { weekday: 'short', day: 'numeric' })}</text>}
            </g>
          );
        })}
        {list.map((p, i) => (
          <rect key={'h' + p.start} className="d-hit" x={ML + i * slot} y={MT - 18} width={slot} height={ih + 18}
            onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} onClick={() => onPick(picked === i ? null : i)}>
            <title>{`${hourLbl(p.start)} — ${p.total} / ${p.cap ?? '—'}`}</title>
          </rect>
        ))}
      </svg>
      {hp && (
        <div className="d-tip" style={{ left: Math.min(w - 210, Math.max(0, xOf(hv!) + 14)), top: 8 }} role="status">
          <b>{f.time(hp.start, tz)}–{f.time(new Date(Date.parse(hp.start) + hp.minutes * 60_000).toISOString(), tz)} {f.zone(hp.start, tz)}</b>
          <span>{t('dc.demand')}: <b>{hp.total}</b>{hp.cap != null && <> · AAR {Number.isInteger(hp.cap) ? hp.cap : hp.cap.toFixed(1)}{hp.over > 0 && <span className="over"> · +{Math.round(hp.over * 10) / 10}</span>}</>}</span>
          {DEMAND_STATUSES.filter(s => hp.status[s]).map(s => <span key={s}><i className={`sw d-${s}`} />{t(`dc.st.${s}`)} {hp.status[s]}</span>)}
          {hp.raw['Past Dept Time'] ? <span className="muted">{t('dc.pastDept')}: {hp.raw['Past Dept Time']}</span> : null}
          <span className="muted small">{t(picked === hv ? 'dc.tipPicked' : 'dc.tipClick')}</span>
        </div>
      )}
      <div className="d-legend" aria-label={t('dc.legend')}>
        {DEMAND_STATUSES.map(s => <span key={s}><i className={`sw d-${s}`} />{t(`dc.st.${s}`)}</span>)}
        <span><i className="sw-line" />{t('dc.aarLine')}</span>
        <span><span className="d-over-l">▲</span>{t('dc.overLegend')}</span>
        <span><i className="sw-frame" />{t('dc.frameLegend')}</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- analysis

function Analysis({ a, v, d, tz, lang, override }: { a: DemandAnalysis; v: AirportView | undefined; d: DemandAirport; tz: string; lang: Lang; override: number | null }) {
  const t = useT();
  const f = useFmt();
  const hh = (iso: string) => f.time(iso, tz);
  const taf = v ? tafIn(v.taf, Date.parse(a.from), Date.parse(a.to)) : null;
  const firmShare = a.firm.share;
  return (
    <section className="d-analysis" aria-label={t('dc.analysis')}>
      <h3>{t('dc.analysisFor', { a: f.timeDay(a.from, tz, null), b: f.timeDay(a.to, tz, a.from), z: f.zone(a.from, tz) })}</h3>
      <div className="d-kpis">
        <div className="d-kpi"><span className="eyebrow">{t('dc.demand')}</span><b>{a.demand}</b><small>{t('dc.arrivalsIn', { h: a.hours })}</small></div>
        <div className="d-kpi"><span className="eyebrow">{t('dc.capacity')}</span><b>{a.capacity != null ? Math.round(a.capacity) : '—'}</b><small>{override ? t('dc.yourRate', { n: override }) : t('dc.faaRate')}</small></div>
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

function Mini({ icao, d, now, on, onClick, override }: { icao: string; d: DemandAirport; now: number; on: boolean; onClick: () => void; override: number | null }) {
  const t = useT();
  const nowH = Math.floor(now / H) * H;
  const list = periods(d, 60, override).filter(p => Date.parse(p.start) >= nowH).slice(0, 8);
  const a = analyse(d, nowH, nowH + 6 * H, override);
  const max = Math.max(4, ...list.map(p => Math.max(p.total, p.cap ?? 0)));
  const W = 150, Hh = 40, bw = W / 8 - 3;
  return (
    <button className={`d-mini${on ? ' on' : ''}${a.overHours.length ? ' over' : ''}`} onClick={onClick} aria-pressed={on}>
      <span className="d-mini-h"><b>{icao}</b><span className="muted">{getAirport(icao)?.city ?? ''}</span></span>
      <svg width={W} height={Hh} aria-hidden>
        {list.map((p, i) => (
          <g key={p.start}>
            <rect className={p.over > 0 ? 'm-over' : 'm-bar'} x={i * (W / 8)} y={Hh - (p.total / max) * Hh} width={bw} height={(p.total / max) * Hh} rx={2} />
            {p.cap != null && <line className="m-cap" x1={i * (W / 8) - 1} x2={i * (W / 8) + bw + 1} y1={Hh - (p.cap / max) * Hh} y2={Hh - (p.cap / max) * Hh} />}
          </g>
        ))}
      </svg>
      <span className="d-mini-f">{a.overHours.length ? <span className="over">{t('dc.miniOver', { n: a.overHours.length })}</span> : <span className="ok">{t('dc.miniOk')}</span>}<span className="muted"> · {t('dc.miniPeak', { n: a.peak?.total ?? 0, c: a.peak?.cap ?? '—' })}</span></span>
    </button>
  );
}

// ---------------------------------------------------------------- view

export function DemandView({ views }: { views: AirportView[] }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const feedState = useLive(s => s.feeds.demand);
  const feed = feedState.data as DemandFeed | null;
  const now = useNow(30_000);
  const [picked, setPicked] = useState<number | null>(null);
  const covered = views.filter(v => feed?.airports[v.icao]?.ok);
  const notCovered = views.filter(v => feed && feed.airports[v.icao] && feed.airports[v.icao].covered === false).map(v => v.icao);
  const failed = views.filter(v => feed && feed.airports[v.icao] && !feed.airports[v.icao].ok && feed.airports[v.icao].covered !== false);
  const sel = covered.find(v => v.icao === prefs.demandSel)?.icao ?? covered[0]?.icao ?? null;
  const entry = sel ? feed?.airports[sel] : null;
  const d = entry?.data ?? null;
  const tz = f.mode === 'utc' ? 'UTC' : getAirport(sel ?? '')?.tz ?? 'UTC';
  const override = sel ? prefs.aarOverride[sel] ?? null : null;
  const list = useMemo(() => (d ? periods(d, prefs.demandGran, override) : []), [d, prefs.demandGran, override]);
  const hourly = useMemo(() => (d ? periods(d, 60, override) : []), [d, override]);
  const frame = frameBounds(prefs.demandFrame, prefs.demandCustom, hourly, now);
  const a = useMemo(() => (d ? analyse(d, frame[0], frame[1], override) : null), [d, frame[0], frame[1], override]);
  useEffect(() => setPicked(null), [sel, prefs.demandGran]);
  const pickedP = picked != null ? list[picked] : null;
  const flights = pickedP && d ? d.buckets.filter(b => Date.parse(b.start) >= Date.parse(pickedP.start) && Date.parse(b.start) < Date.parse(pickedP.start) + pickedP.minutes * 60_000).flatMap(b => b.flights).sort((x, y) => (x.etaIso ?? '').localeCompare(y.etaIso ?? '')) : [];
  const nowH = Math.floor(now / H) * H;
  const hourOpts = hourly.map(p => Math.round((Date.parse(p.start) - nowH) / H));
  const v = views.find(x => x.icao === sel);
  const frameRows = hourly.filter(p => Date.parse(p.start) >= frame[0] && Date.parse(p.start) < frame[1]);
  const statusOfFlight = (fl: { etd: string; eta: string }) => (fl.eta.startsWith('A') ? 'arrived' : fl.etd.startsWith('A') ? 'active' : 'notDeparted') as DemandStatus;
  return (
    <Panel id="demand" title={t('dc.title')} sub={t('dc.sub')} actions={
      <>
        {d?.updated && <Fresh stale={Date.now() - Date.parse(d.updated) > 20 * 60_000} label={t('dc.updated', { t: f.time(d.updated, tz) })} />}
        <button className={`btn btn-sm${feedState.loading ? ' spin' : ''}`} onClick={() => refreshDemand(true)} disabled={feedState.loading}><Icon.refresh />{t('ol.retrieve')}</button>
      </>
    }>
      {feedState.error && <p className="note warn">{feedState.error}</p>}
      {!feed && <p className="empty">{t('loading')}</p>}
      {feed && (
        <>
          <div className="d-minis">
            {covered.map(x => <Mini key={x.icao} icao={x.icao} d={feed.airports[x.icao].data!} now={now} on={x.icao === sel} override={prefs.aarOverride[x.icao] ?? null} onClick={() => patch({ demandSel: x.icao })} />)}
          </div>
          {(notCovered.length > 0 || failed.length > 0) && (
            <p className="small muted d-cover">
              {notCovered.length > 0 && t('dc.notCovered', { x: notCovered.join(', ') })}
              {failed.length > 0 && <span className="src-warn"> {t('dc.failed', { x: failed.map(x => `${x.icao} (${feed.airports[x.icao].error})`).join(', ') })}</span>}
            </p>
          )}
          {!covered.length && <p className="empty">{t('dc.none')}</p>}
          {d && sel && a && (
            <div className="d-main">
              <div className="d-head">
                <div className="d-title">
                  <b>{sel}</b><span>{getAirport(sel)?.name ?? ''}</span>
                  {v?.metar && <CatBadge cat={v.metar.cat.cat} small />}
                  <span className={`tag ${/no gdp|none/i.test(d.control ?? '') ? 'tag-ok' : 'tag-warn'}`}>{d.control ?? '—'}</span>
                </div>
                <span className="small muted">{t('dc.window', { a: f.timeDay(hourly[0]?.start, tz, null), b: f.timeDay(hourly.length ? new Date(Date.parse(hourly[hourly.length - 1].start) + H).toISOString() : null, tz, hourly[0]?.start), z: f.zone(hourly[0]?.start ?? new Date().toISOString(), tz) })}{d.cancelled ? ` · ${t('dc.cancelled', { n: d.cancelled })}` : ''}</span>
              </div>
              <div className="d-controls">
                <Seg label={t('dc.frame')} small value={prefs.demandFrame} onChange={x => patch({ demandFrame: x })} options={[
                  { v: 'next3', label: t('dc.next3') }, { v: 'next6', label: t('dc.next6') }, { v: 'all', label: t('dc.all') }, { v: 'custom', label: t('dc.custom') },
                ]} />
                {prefs.demandFrame === 'custom' && (
                  <span className="d-custom">
                    <select aria-label={t('dc.from')} value={prefs.demandCustom[0]} onChange={e => { const a0 = Number(e.target.value); patch({ demandCustom: [a0, Math.max(a0 + 1, prefs.demandCustom[1])] }); }}>
                      {hourOpts.slice(0, -1).map(o => <option key={o} value={o}>{f.time(new Date(nowH + o * H).toISOString(), tz)}</option>)}
                    </select>
                    →
                    <select aria-label={t('dc.to')} value={prefs.demandCustom[1]} onChange={e => patch({ demandCustom: [prefs.demandCustom[0], Number(e.target.value)] })}>
                      {hourOpts.map(o => o + 1).filter(o => o > prefs.demandCustom[0]).map(o => <option key={o} value={o}>{f.time(new Date(nowH + o * H).toISOString(), tz)}</option>)}
                    </select>
                  </span>
                )}
                <Seg label={t('dc.gran')} small value={prefs.demandGran} onChange={x => patch({ demandGran: x })} options={[{ v: 60, label: t('dc.hourly') }, { v: 15, label: t('dc.min15') }]} />
                <label className="d-aar-in">
                  <span>{t('dc.rateLabel')}</span>
                  <input type="number" min={1} max={120} inputMode="numeric" placeholder={`FAA ${d.defaultAar ?? ''}`} value={override ?? ''}
                    onChange={e => { const n = Number(e.target.value); const next = { ...prefs.aarOverride }; if (e.target.value && n > 0) next[sel] = n; else delete next[sel]; patch({ aarOverride: next }); }} />
                  {override != null && <button className="linkish small" onClick={() => { const next = { ...prefs.aarOverride }; delete next[sel]; patch({ aarOverride: next }); }}>{t('dc.useFaa')}</button>}
                </label>
              </div>
              <div className="d-body">
                <div className="d-chartbox">
                  <DemandChart list={list} frame={frame} now={now} tz={tz} onPick={setPicked} picked={picked} lang={prefs.lang} />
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
                                <td><i className={`sw d-${statusOfFlight(fl)}`} />{t(`dc.st.${statusOfFlight(fl)}`)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="small muted">{t('dc.prefixes')}</p>
                    </div>
                  )}
                </div>
                <Analysis a={a} v={v} d={d} tz={tz} lang={prefs.lang} override={override} />
              </div>
              <Disclosure summary={<>{t('dc.table')} ({frameRows.length})</>}>
                <div className="scroll">
                  <table className="xwtab d-htab">
                    <thead><tr><th>{t('dc.hour')}</th><th className="num">{t('dc.demand')}</th>{DEMAND_STATUSES.map(s => <th key={s} className="num">{t(`dc.st.${s}`)}</th>)}<th className="num">AAR</th><th className="num">Δ</th></tr></thead>
                    <tbody>
                      {frameRows.map(p => (
                        <tr key={p.start} className={p.over > 0 ? 'over' : ''}>
                          <td className="mono">{f.timeDay(p.start, tz, new Date(now).toISOString())}</td>
                          <td className="num"><b>{p.total}</b></td>
                          {DEMAND_STATUSES.map(s => <td key={s} className="num">{p.status[s] || ''}</td>)}
                          <td className="num">{p.cap ?? '—'}</td>
                          <td className={`num${p.over > 0 ? ' over' : ''}`}>{p.cap != null ? (p.total - p.cap > 0 ? `+${p.total - p.cap}` : p.total - p.cap) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
              <Disclosure summary={t('dc.about')}>
                <div className="small">
                  <p>{t('dc.aboutText')}</p>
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
