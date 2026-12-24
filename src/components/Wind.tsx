import { windBand } from '../windScale';
import { WindReading } from './WindReading';
// Runway + wind graphic (true-north-up geometry from threshold coordinates) and crosswind comparison.
import { useMemo, type ReactNode } from 'react';
import type { Wind } from '../../shared/types';
import { checkRunwayWind, crossLimit, norm360, runwayWind, type ComponentCheck, type LimitBasis, type LimitStatus, type RunwayWind, type SurfaceCond, type WindCheck } from '../../shared/wind';
import { allEnds, displayHeading, findEnd, fmtHdg, type Airport } from '../airports';
import { condCtx, type AirportView, type WindAssessment } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist, type XwCalc } from '../store';
import { Icon, Seg } from '../ui';
import type { WindAtEnd } from '../weatherWind';

const R = (d: number) => (d * Math.PI) / 180;
const r0 = (v: number) => Math.round(v);

export function windLabel(w: Wind | null, ap: Airport | null, magnetic: boolean, t: (k: string, v?: Record<string, string | number>) => string): string {
  if (!w || w.missing) return '—';
  if (w.calm) return t('xw.calm');
  const g = w.gust ? `G${w.gust}` : '';
  if (w.variable || w.dir == null) return `VRB ${w.speed}${g} kt`;
  const d = fmtHdg(displayHeading(w.dir, ap, magnetic));
  const v = w.varFrom != null && w.varTo != null ? ` (${fmtHdg(displayHeading(w.varFrom, ap, magnetic))}V${fmtHdg(displayHeading(w.varTo, ap, magnetic))})` : '';
  return `${d}°${magnetic ? 'M' : 'T'} ${w.speed}${g} kt${v}`;
}

/** Largest tailwind (sustained, gust or sector worst case) among the given runway ends. */
export function maxTail(list: RunwayWind[]): { kt: number; runway: string } | null {
  let best: { kt: number; runway: string } | null = null;
  for (const x of list) {
    const kt = Math.max(-(x.sustained?.head ?? 0), -(x.gust?.head ?? 0), x.worst?.tail ?? 0);
    if (kt >= 1 && (!best || kt > best.kt)) best = { kt: r0(kt), runway: x.runway };
  }
  return best;
}

/** The one-line crosswind summary shown on cards: value + runway + side + tailwind + observation time. */
/** Short "XWIND 28 > 25" / "TAILWIND 4/5" labels for the worst crosswind and tailwind cases that are near or over a limit. */
export function limitPills(a: WindAssessment | null | undefined, t: (k: string, v?: Record<string, string | number>) => string): Array<{ key: string; status: LimitStatus; text: string; title: string }> {
  if (!a) return [];
  const out: Array<{ key: string; status: LimitStatus; text: string; title: string }> = [];
  for (const [k, code] of [['cross', 'XW'], ['tail', 'TW']] as const) {
    const c = k === 'cross' ? a.worstCross : a.worstTail;
    const x = c?.[k];
    if (!c || !x || (x.status !== 'over' && x.status !== 'near')) continue;
    const possible = x.why === 'sector' || x.why === 'vrb';
    const v = possible ? `≤${x.worst}` : String(x.value);
    const why = k === 'cross' && c.basis !== 'cond' ? ` · ${t(`lim.b.${c.basis}.short`)}` : '';
    out.push({ key: code, status: x.status, text: `${t(`att.${code}`)} ${v}${x.status === 'over' ? ' > ' : '/'}${x.limit}${why}`, title: `${c.runway} · ${limitMessage(x, k, c.cond, t, c.basis)}` });
  }
  return out;
}

export function XwSummary({ rw, tail, allEnds, obsLabel, assess }: { rw: RunwayWind | null; tail: RunwayWind[]; allEnds: boolean; obsLabel?: ReactNode; assess?: WindAssessment | null }) {
  const t = useT();
  const tw = maxTail(tail);
  const pills = allEnds ? [] : limitPills(assess, t);
  let val: ReactNode = '—', ctx: ReactNode = null;
  if (!rw || rw.uncertainty === 'missing') ctx = <span className="ctx">{t('xw.noWind')}</span>;
  else if (rw.uncertainty === 'no-geometry') ctx = <span className="ctx">{t('xw.noGeom')}</span>;
  else if (rw.uncertainty === 'calm') val = t('xw.calm');
  else if (rw.uncertainty === 'variable') {
    val = <>≤{r0(rw.worst!.cross)}{rw.worst!.crossGust ? `G${r0(rw.worst!.crossGust)}` : ''}<small>kt</small></>;
    ctx = <span className="unc">{t('xw.vrbShort')}</span>;
  } else {
    const s = rw.sustained!, g = rw.gust;
    val = <>{r0(s.cross)}{g && r0(g.cross) > r0(s.cross) ? `G${r0(g.cross)}` : ''}<small>kt</small></>;
    ctx = (
      <span className="ctx">
        {t('xw.rwyShort')} <b className="mono">{rw.runway}</b>{s.side ? ` · ${t(`xw.from${s.side}`)}` : ''}
        {rw.worst && <span className="unc"> · {t('xw.sectorShort', { v: r0(rw.worst.cross) })}</span>}
      </span>
    );
  }
  return (
    <>
      <span className="lbl">{t('xw.title')}</span>
      <span className="val">{val}</span>
      {ctx}
      {tw && <span className="tw">{t('xw.twShort', { v: tw.kt, r: tw.runway })}</span>}
      {allEnds && rw && <span className="ctx">· {t('xw.worstAll')}</span>}
      {obsLabel && <span className="ctx hide-sm">· {obsLabel}</span>}
      {pills.length > 0 && <span className="lim-pills">{pills.map(p => <span key={p.key} className={`lim-pill st-${p.status}`} title={p.title}>{p.text}</span>)}</span>}
      <span className="chev"><Icon.chevron /></span>
    </>
  );
}

/** Wind entered in the calculator (display reference) converted to a METAR-style true wind; null when incomplete. */
export function manualWind(c: XwCalc, ap: Airport | null, magnetic: boolean): Wind | null {
  const num = (x: string) => (x.trim() === '' ? NaN : Number(x));
  const spd = num(c.spd);
  if (!Number.isFinite(spd) || spd < 0 || spd > 200) return null;
  if (spd === 0) return { dir: null, variable: false, speed: 0, gust: null, calm: true };
  const d = num(c.dir);
  if (!Number.isFinite(d) || d < 0 || d > 360) return null;
  const g = num(c.gust);
  return { dir: norm360(magnetic && ap ? d + ap.magVar : d), variable: false, speed: spd, gust: Number.isFinite(g) && g > spd ? g : null, calm: false };
}

const NO_CALC: XwCalc = { src: 'obs', dir: '', spd: '', gust: '' };

/** Inline crosswind detail: calculator, runway/wind graphic (tap a runway), comparison table, reference and criteria note. */
export function CrosswindDetail({ v, wind, caption, note, atEnd, defaultEnd }: { atEnd?: WindAtEnd; defaultEnd?: string | null; v: AirportView; wind: Wind | null; caption: string; note?: ReactNode }) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const setPref = usePersist(s => s.setPref);
  const calc = useLive(s => s.ui.xwCalc[v.icao]) ?? NO_CALC;
  const sel = useLive(s => s.ui.rwySel[v.icao]) ?? defaultEnd ?? v.worstXw?.runway ?? v.inUse[0] ?? null;
  const setSel = (r: string) => useLive.getState().setUi({ rwySel: { ...useLive.getState().ui.rwySel, [v.icao]: r } });
  const end = sel && v.ap ? v.ap.runways.flatMap(r => r.ends).find(e => e.id === sel) : null;
  const manual = calc.src === 'manual';
  const eff = manual ? manualWind(calc, v.ap, magnetic) : wind;
  const effCaption = manual ? t('calc.manual') : caption;
  const sources = manual ? undefined : atEnd;
  const effectiveAt = (id: string) => sources ? sources(id).wind : eff;
  const l = v.limits;
  return (
    <div className="xw-wrap">
      <div>
        <RunwayWindDiagram ap={v.ap} wind={eff} selected={sel} inUse={v.inUse} onSelect={setSel} caption={effCaption} />
        <p className="small muted center">{t('xw.tapRunway')}</p>
      </div>
      <div>
        <WindCalc v={v} wind={eff} atEnd={sources} obsWind={wind} caption={caption} sel={sel} onSelect={setSel} />
        <div className="xw-head">
          <Seg label={t('xw.ref')} small value={magnetic ? 'M' : 'T'} onChange={x => setPref('magnetic', x === 'M')} options={[{ v: 'M', label: t('xw.mag') }, { v: 'T', label: t('xw.true') }]} />
          {manual ? <span className="small tag tag-info">{t('calc.manualNote')}</span> : note}
        </div>
        {!v.windsInUse && <p className="note">{t('xw.allEnds')}</p>}
        <CrosswindTable ap={v.ap} wind={eff} atEnd={sources} inUse={v.inUse} selected={sel} onSelect={setSel} check={id => { const { g, ctx } = condCtx(v, id, v.condOverride, l); return checkRunwayWind(runwayWind(effectiveAt(id), id, findEnd(v.ap, id)?.end.hdgTrue ?? null), l, g.cond, ctx); }} />
        <details className="disc">
          <summary><Icon.chevron />{t('xw.criteria')}</summary>
          <div className="disc-b small">
            <p>{t('xw.criteriaText', { d: l.dry, w: l.wet, c: l.contam, t: l.tail, bx: l.nearXw, bt: l.nearTw })}</p>
            {l.lowVis && <p data-xw-lowvis-rule>{t('xw.lowVisText', { sm: l.lowVis.visSm, ft: l.lowVis.rvrFt != null ? l.lowVis.rvrFt.toLocaleString(usePersist.getState().prefs.lang === 'fr' ? 'fr-CA' : 'en-CA') : '—', w: Math.min(l.dry, l.wet) })}</p>}
            {l.trace != null && <p data-xw-trace-rule>{t('xw.traceText', { v: l.trace })}</p>}
            <p>{t('xw.brakingNote')}</p>
            <p>{t('xw.geomNote', { v: v.ap ? `${Math.abs(v.ap.magVar).toFixed(1)}°${v.ap.magVar < 0 ? 'W' : 'E'}` : '—' })}</p>
            {end?.hdgTrue != null && <p className="mono">{sel}: {end.hdgTrue.toFixed(1)}°T / {fmtHdg(displayHeading(end.hdgTrue, v.ap, true))}°M · {end.hdgSrc}</p>}
            <p className="mono">{windLabel(eff, v.ap, magnetic, t)}</p>
          </div>
        </details>
      </div>
    </div>
  );
}

const kt = (s: number | null, g: number | null) => (s == null ? '—' : `${Math.round(s)}${g != null && Math.round(g) > Math.round(s) ? `G${Math.round(g)}` : ''}`);
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** One sentence explaining why a component is near or over its limit. */
/** The line of the criteria a crosswind limit comes from, in words: "dry", "dry, low visibility", "trace-depth contamination". */
export const basisLabel = (cond: SurfaceCond, basis: LimitBasis | undefined, t: (k: string) => string) =>
  (basis && basis !== 'cond' ? t(`lim.b.${basis}`) : t(`cond.${cond}`).toLowerCase());

export function limitMessage(x: ComponentCheck, k: 'cross' | 'tail', cond: SurfaceCond, t: (k: string, v?: Record<string, string | number>) => string, basis?: LimitBasis): string {
  const name = t(`lim.k.${k}`);
  const c = k === 'cross' ? ` (${basisLabel(cond, basis, t)})` : '';
  const vars = { k: cap(name), kl: name, v: x.value ?? '', w: x.worst ?? '', l: x.limit, d: (x.value ?? 0) - x.limit, c };
  if (x.why === 'over') return t('lim.msg.over', vars);
  if (x.why === 'band') return t(x.value === x.limit ? 'lim.msg.at' : 'lim.msg.band', vars);
  if (x.why === 'sector') return t('lim.msg.sector', vars);
  if (x.why === 'vrb') return t('lim.msg.vrb', vars);
  return '';
}

function Gauge({ x }: { x: ComponentCheck }) {
  const val = x.value ?? 0, worst = x.worst ?? 0;
  const scale = Math.max(x.limit * 1.5, x.limit + 6, val + 2, worst + 2);
  const pct = (n: number) => `${Math.min(100, Math.max(0, (n / scale) * 100))}%`;
  return (
    <div className="gauge" aria-hidden>
      {worst > val && <i className="ghost" style={{ width: pct(worst) }} />}
      <i style={{ width: pct(val) }} />
      <span className="lim" style={{ left: pct(x.limit) }} />
    </div>
  );
}

function Tile({ label, value, sub, x, extra }: { label: string; value: ReactNode; sub: ReactNode; x?: ComponentCheck; extra?: ReactNode }) {
  return (
    <div className={`ctile${x ? ` st-${x.status}` : ''}`}>
      <span className="eyebrow">{label}</span>
      <span className="v">{value}</span>
      {x && x.status !== 'unknown' && <Gauge x={x} />}
      <span className="sub">{sub}</span>
      {extra}
    </div>
  );
}

/** Crosswind calculator: pick a runway, take the observed wind or enter one, and see head/tail/crosswind against the limits. */
export function WindCalc({ v, wind, obsWind, caption, sel, onSelect, atEnd }: { atEnd?: WindAtEnd; v: AirportView; wind: Wind | null; obsWind: Wind | null; caption: string; sel: string | null; onSelect: (r: string) => void }) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const calc = useLive(s => s.ui.xwCalc[v.icao]) ?? NO_CALC;
  const setCalc = (p: Partial<XwCalc>) => { const ui = useLive.getState().ui; useLive.getState().setUi({ xwCalc: { ...ui.xwCalc, [v.icao]: { ...(ui.xwCalc[v.icao] ?? NO_CALC), ...p } } }); };
  const setCond = (c: SurfaceCond | 'auto') => {
    const next = { ...useLive.getState().ui.rwyCond };
    if (c === 'auto') delete next[v.icao]; else next[v.icao] = c;
    useLive.getState().setUi({ rwyCond: next });
  };
  const toManual = () => {
    // start from the observed wind, in the displayed reference
    const o = obsWind;
    const fill = !calc.spd && o && !o.missing ? {
      dir: o.dir != null && !o.variable && !o.calm ? String(displayHeading(o.dir, v.ap, magnetic)) : '',
      spd: String(o.calm ? 0 : o.speed), gust: o.gust ? String(o.gust) : '',
    } : {};
    setCalc({ src: 'manual', ...fill });
  };
  const ends = allEnds(v.ap).map(e => e.end);
  const checkFor = (id: string) => {
    const f = findEnd(v.ap, id);
    const { g: cg, ctx } = condCtx(v, id, v.condOverride, v.limits);
    return { cg, c: checkRunwayWind(runwayWind(atEnd ? atEnd(id).wind : wind, id, f?.end.hdgTrue ?? null), v.limits, cg.cond, ctx) };
  };
  const cur = sel ? checkFor(sel) : null;
  const c: WindCheck | null = cur?.c ?? null;
  const l = v.limits;
  const apOwn = usePersist(s => s.prefs.windLimitsAp[v.icao]);
  const autoText = (g: { from: string; detail: string }) => (g.from === 'default' ? t('calc.autoNone') : t('calc.autoFrom', { d: g.detail }));
  const msgs = c ? (['cross', 'tail'] as const).filter(k => c[k].status === 'near' || c[k].status === 'over').map(k => ({ k, st: c[k].status, text: limitMessage(c[k], k, c.cond, t, c.basis) })) : [];
  const openLimits = () => { useLive.getState().setUi({ modal: 'settings' }); setTimeout(() => document.getElementById('set-limits')?.scrollIntoView({ block: 'start' }), 60); };
  const vrb = c && c.cross.why === 'vrb';
  const sideTxt = c?.side ? ` ${t(`xw.from${c.side}`)}` : '';
  return (
    <section className="calc" aria-label={t('calc.title')}>
      <div className="calc-h">
        <h4>{t('calc.title')}</h4>
        {c && <span className={`lim-pill st-${c.status}`}>{t(`lim.${c.status}`)}</span>}
      </div>

      <div className="calc-row">
        <span className="k">{t('calc.runway')}</span>
        <div className="rwy-chips" role="radiogroup" aria-label={t('calc.runway')}>
          {ends.length ? ends.map(e => {
            const st = checkFor(e.id).c.status;
            return (
              <button key={e.id} role="radio" aria-checked={sel === e.id} className={`rwy-chip st-${st}${sel === e.id ? ' on' : ''}${v.inUse.includes(e.id) ? ' use' : ''}`} onClick={() => onSelect(e.id)}
                title={`${e.id}${v.inUse.includes(e.id) ? ` · ${t('xw.inUse')}` : ''} · ${t(`lim.${st}`)}`}>{e.id}</button>
            );
          }) : <span className="muted small">{t('xw.noGeom')}</span>}
        </div>
      </div>

      <div className="calc-row">
        <span className="k">{t('calc.wind')}</span>
        <div className="calc-wind">
          <Seg label={t('calc.wind')} small value={calc.src} onChange={x => (x === 'manual' ? toManual() : setCalc({ src: 'obs' }))} options={[{ v: 'obs', label: caption }, { v: 'manual', label: t('calc.manual') }]} />
          {calc.src === 'obs' ? <span className="windtxt">{windLabel(obsWind, v.ap, magnetic, t)}</span> : (
            <span className="calc-man">
              <label><input inputMode="numeric" aria-label={t('calc.dir')} placeholder="270" value={calc.dir} onChange={e => setCalc({ dir: e.target.value.replace(/[^\d]/g, '').slice(0, 3) })} />°{magnetic ? 'M' : 'T'}</label>
              <label><input inputMode="numeric" aria-label={t('calc.speed')} placeholder="15" value={calc.spd} onChange={e => setCalc({ spd: e.target.value.replace(/[^\d]/g, '').slice(0, 3) })} /></label>
              <label>G<input inputMode="numeric" aria-label={t('calc.gust')} placeholder="—" value={calc.gust} onChange={e => setCalc({ gust: e.target.value.replace(/[^\d]/g, '').slice(0, 3) })} />kt</label>
            </span>
          )}
        </div>
      </div>

      <div className="calc-row">
        <span className="k">{t('calc.surface')}</span>
        <div className="calc-wind">
          <Seg label={t('calc.surface')} small value={v.condOverride ?? 'auto'} onChange={x => setCond(x)}
            options={[{ v: 'auto', label: t('calc.auto') }, { v: 'dry', label: t('cond.dry') }, { v: 'wet', label: t('cond.wet') }, { v: 'contam', label: t('cond.contam') }]} />
          {cur && <span className="small muted">{v.condOverride ? t('calc.condManual') : <><b>{t(`cond.${cur.cg.cond}`)}</b> · {autoText(cur.cg)}</>}</span>}
        </div>
      </div>
      {c && c.basis !== 'cond' && (
        <p className="note small calc-basis" role="status" data-xw-basis={c.basis}>
          {c.basis === 'lowvis' ? t('calc.basis.lowvis', { sm: l.lowVis?.visSm ?? '', ft: l.lowVis?.rvrFt != null ? l.lowVis.rvrFt.toLocaleString(usePersist.getState().prefs.lang === 'fr' ? 'fr-CA' : 'en-CA') : '—', v: c.cross.limit }) : t('calc.basis.trace', { v: c.cross.limit })}
        </p>
      )}

      {!sel ? <p className="small muted">{t('calc.pickRunway')}</p> : !wind ? <p className="small muted">{calc.src === 'manual' ? t('calc.enterWind') : t('xw.noWind')}</p> : c && c.status === 'unknown' ? <p className="small muted">{t('xw.noGeom')}</p> : c && (
        <>
          <div className="calc-tiles">
            <Tile label={t('xw.head')} value={vrb ? '—' : <>{kt(c.head.steady, c.head.gust)}<small>kt</small></>} sub={t('calc.noLimit')} />
            <Tile label={t('xw.tail')} x={c.tail}
              value={vrb ? <>≤{c.tail.worst}<small>kt</small></> : <>{kt(c.tail.steady, c.tail.gust)}<small>kt</small></>}
              sub={<>{t('calc.limit', { v: c.tail.limit })}{c.tail.why === 'sector' ? ` · ${t('calc.sector', { v: c.tail.worst ?? '' })}` : ''}</>} />
            <Tile label={t('xw.title')} x={c.cross}
              value={vrb ? <>≤{c.cross.worst}<small>kt</small></> : <>{kt(c.cross.steady, c.cross.gust)}<small>kt{sideTxt}</small></>}
              sub={<>{t('calc.limitCond', { v: c.cross.limit, c: basisLabel(c.cond, c.basis, t) })}{c.cross.why === 'sector' ? ` · ${t('calc.sector', { v: c.cross.worst ?? '' })}` : ''}</>} />
          </div>
          <div className={`calc-status st-${c.status}`} role="status">
            {msgs.length ? msgs.map(m => <span key={m.k}>{m.text}</span>) : <span>{t('calc.allOk', { r: c.runway })}</span>}
          </div>
        </>
      )}

      <p className="calc-lims small muted">
        {t('calc.limitsLine', { d: l.dry, w: l.wet, c: l.contam, t: l.tail })}{l.trace != null ? ` · ${t('calc.traceLine', { v: l.trace })}` : ''}{l.lowVis ? ` · ${t('calc.lowVisLine', { v: Math.min(l.dry, l.wet) })}` : ''}{apOwn ? ` · ${t('calc.apValues', { x: v.icao })}` : ''}{' '}
        <button className="linkish" onClick={openLimits}>{t('calc.editLimits')}</button>
      </p>
      {crossLimit(l, 'dry') <= 0 && <p className="note warn">{t('calc.badLimits')}</p>}
    </section>
  );
}

export function RunwayWindDiagram({ ap, wind, selected, inUse, onSelect, size = 300, caption, bare }: {
  ap: Airport | null; wind: Wind | null; selected: string | null; inUse: string[]; onSelect?: (r: string) => void; size?: number; caption?: string; bare?: boolean;
}) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const geom = useMemo(() => {
    if (!ap) return null;
    const lat0 = ap.lat, lon0 = ap.lon, k = Math.cos(R(lat0));
    const pts: Array<{ x: number; y: number }> = [];
    const rws = ap.runways.map(rw => {
      const ends = rw.ends.map(e => ({ e, x: e.lon != null ? (e.lon - lon0) * k : null, y: e.lat != null ? -(e.lat - lat0) : null }));
      ends.forEach(p => { if (p.x != null && p.y != null) pts.push({ x: p.x, y: p.y }); });
      return { rw, ends };
    });
    if (!pts.length) return null;
    const cx = (Math.min(...pts.map(p => p.x)) + Math.max(...pts.map(p => p.x))) / 2;
    const cy = (Math.min(...pts.map(p => p.y)) + Math.max(...pts.map(p => p.y))) / 2;
    const ext = Math.max(...pts.map(p => Math.hypot(p.x - cx, p.y - cy))) || 1;
    return { rws, cx, cy, ext };
  }, [ap]);
  const C = size / 2, ringR = C - 18, plotR = ringR - 34;
  const toXY = (x: number, y: number) => [C + ((x - geom!.cx) / geom!.ext) * plotR, C + ((y - geom!.cy) / geom!.ext) * plotR];
  const polar = (deg: number, r: number) => [C + r * Math.sin(R(deg)), C - r * Math.cos(R(deg))];
  const lang = usePersist(s => s.prefs.lang);
  const mean = windBand(wind?.speed, lang);
  const peak = windBand(wind?.gust, lang, true);
  const beam = (() => {
    if (!wind || wind.missing || wind.calm || wind.variable || wind.dir == null) return null;
    const half = wind.varFrom != null && wind.varTo != null ? Math.max(5, norm360(wind.varTo - wind.varFrom) / 2) : 5;
    const mid = wind.varFrom != null && wind.varTo != null ? norm360(wind.varFrom + norm360(wind.varTo - wind.varFrom) / 2) : wind.dir;
    const len = Math.min(ringR - (wind.gust ? 16 : 6), 40 + wind.speed * 4);
    const glen = wind.gust ? Math.min(ringR - 6, 40 + wind.gust * 4) : 0;
    const [ax, ay] = polar(mid - half, ringR);
    const [bx, by] = polar(mid + half, ringR);
    const [tx, ty] = polar(mid, ringR - len);
    const [gx, gy] = polar(mid, ringR - glen);
    return { a: [ax, ay], b: [bx, by], tip: [tx, ty], g: wind.gust ? [gx, gy] : null, mid };
  })();
  const varN = ap ? ap.magVar : 0;
  return (
    <figure className="rwdiag">
      <svg viewBox={`0 0 ${size} ${size}`} width="100%" role="img" aria-label={`${t('wx.windDiagram')} ${ap?.icao ?? ''}: ${windLabel(wind, ap, magnetic, t)}`}>
        <circle cx={C} cy={C} r={ringR} className="ring" />
        {Array.from({ length: 36 }, (_, i) => i * 10).map(d => {
          const [x1, y1] = polar(d, ringR), [x2, y2] = polar(d, ringR - (d % 90 === 0 ? 9 : d % 30 === 0 ? 6 : 3));
          return <line key={d} x1={x1} y1={y1} x2={x2} y2={y2} className="tick" />;
        })}
        {[0, 90, 180, 270].map(d => { const [x, y] = polar(d, ringR + 10); return <text key={d} x={x} y={y + 4} className="card">{['N', 'E', 'S', 'W'][d / 90]}</text>; })}
        {magnetic && ap && (() => { const [x, y] = polar(varN, ringR + 2); const [x2, y2] = polar(varN, ringR - 12); const [tx, ty] = polar(varN, ringR - 21); /* magnetic north lies at true bearing = declination */ return <g className="magn"><line x1={x} y1={y} x2={x2} y2={y2} /><text x={tx} y={ty + 3.5} textAnchor="middle">M</text></g>; })()}
        {beam && (
          <g className="beam">
            {beam.g && <polygon points={`${beam.a.join(',')} ${beam.b.join(',')} ${beam.g.join(',')}`} className="beam-gust" style={{ fill: peak?.color, stroke: peak?.color }}><title>{peak?.title}</title></polygon>}
            <polygon points={`${beam.a.join(',')} ${beam.b.join(',')} ${beam.tip.join(',')}`} className="beam-core" style={{ fill: mean?.color, stroke: mean?.color }}><title>{mean?.title}</title></polygon>
          </g>
        )}
        {wind?.variable && <circle cx={C} cy={C} r={ringR - 5} className="vrb" style={{ stroke: mean?.color }}><title>{mean?.title}</title></circle>}
        {geom && geom.rws.map(({ rw, ends }, i) => {
          if (ends.length < 2 || ends.some(p => p.x == null)) return null;
          const [x1, y1] = toXY(ends[0].x!, ends[0].y!), [x2, y2] = toXY(ends[1].x!, ends[1].y!);
          const ids = ends.map(p => p.e.id);
          const isSel = selected != null && ids.includes(selected);
          const isUse = ids.some(id => inUse.includes(id));
          const w = Math.max(5, Math.min(11, ((rw.widthFt ?? 150) / 200) * 9));
          const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
          const ux = dx / L, uy = dy / L;
          return (
            <g key={i} className={`rw${isSel ? ' sel' : ''}${isUse ? ' use' : ''}`}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={w} className="rw-body" />
              <line x1={x1} y1={y1} x2={x2} y2={y2} className="rw-center" />
              {ends.map((p, k) => {
                const id = p.e.id;
                // landing direction for this end, and a sideways nudge so parallel L/C/R labels do not overlap
                const [dx2, dy2] = k === 0 ? [ux, uy] : [-ux, -uy];
                const side = /R$/.test(id) ? 9 : /L$/.test(id) ? -9 : 0;
                const [bx, by] = k === 0 ? [x1 - ux * 16, y1 - uy * 16] : [x2 + ux * 16, y2 + uy * 16];
                const px = bx - dy2 * side, py = by + dx2 * side;
                return (
                  <g key={id} className={`rw-end${selected === id ? ' sel' : ''}${inUse.includes(id) ? ' use' : ''}`} onClick={() => onSelect?.(id)} role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined}
                    onKeyDown={e => { if (onSelect && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(id); } }} aria-label={`${t('xw.rwy')} ${id}`}>
                    <circle cx={px} cy={py} r={13} className="rw-hit" />
                    <text x={px} y={py + 4}>{id}</text>
                  </g>
                );
              })}
            </g>
          );
        })}
        {!geom && <text x={C} y={C} className="center-note">{t('xw.noGeom')}</text>}
        {wind?.calm && <text x={C} y={C + 4} className="center-note strong" style={{ fill: mean?.color }}><title>{mean?.title}</title>{t('xw.calm')}</text>}
      </svg>
      {!bare && <figcaption>
        <span className="windtxt"><WindReading wind={wind} text={windLabel(wind, ap, magnetic, t)} lang={lang} /></span>
        <span className="muted">{magnetic ? t('xw.mag') : t('xw.true')}{caption ? ` · ${caption}` : ''}</span>
      </figcaption>}
    </figure>
  );
}

export function CrosswindTable({ ap, wind, inUse, selected, onSelect, check, atEnd }: { atEnd?: WindAtEnd; ap: Airport | null; wind: Wind | null; inUse: string[]; selected: string | null; onSelect: (r: string) => void; check?: (id: string) => WindCheck }) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const ids = inUse.length ? inUse : allEnds(ap).map(e => e.end.id);
  const rows = ids.map(id => {
    const f = findEnd(ap, id), obs = atEnd?.(id);
    const reading = obs ? obs.wind : wind;
    return { id, f, obs, wind: reading, rw: runwayWind(reading, id, f?.end.hdgTrue ?? null) };
  });
  const cell = (v: number | undefined | null) => (v == null ? '—' : String(Math.round(Math.abs(v))));
  return (
    <div className="scroll">
      <table className="xwtab">
        <thead>
          <tr><th>{t('xw.rwy')}</th><th className="num">{magnetic ? 'M' : 'T'}°</th><th className="num">{t('xw.head')}/{t('xw.tail')}</th><th className="num">{t('xw.cross')}</th><th className="num">{t('xw.gustCol')}</th><th>{t('xw.side')}</th></tr>
        </thead>
        <tbody>
          {rows.map(({ id, f, rw, obs, wind }) => {
            const s = rw.sustained, g = rw.gust;
            const tail = s && s.head <= -1;
            const ck = check?.(id);
            const stX = ck ? ` st-${ck.cross.status}` : '', stT = ck && (tail || (g && g.head <= -1)) ? ` st-${ck.tail.status}` : '';
            return (
              <tr key={id} className={`${selected === id ? 'sel' : ''}${inUse.includes(id) ? ' use' : ''}`} onClick={() => onSelect(id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onSelect(id); }} aria-selected={selected === id}>
                <td><b className="mono">{id}</b>{inUse.includes(id) && <span className="use-dot" title={t('xw.inUse')} />}{obs && <small style={{display:'block'}}>{obs.station ?? obs.source}</small>}</td>
                <td className="num mono">{f?.end.hdgTrue != null ? fmtHdg(displayHeading(f.end.hdgTrue, ap, magnetic)) : '—'}</td>
                {rw.uncertainty === 'variable' ? (
                  <td className="num uncertain" colSpan={3}>{t('xw.variable', { v: Math.round(rw.worst!.cross) })}</td>
                ) : rw.uncertainty === 'no-geometry' || rw.uncertainty === 'missing' ? (
                  <td className="num muted" colSpan={3}>{rw.uncertainty === 'missing' ? t('xw.noWind') : t('xw.noGeom')}</td>
                ) : (
                  <>
                    <td className={`num${tail ? ' tw' : ''}${stT}`}>{s ? (tail ? `TW ${cell(s.head)}` : `${cell(s.head)}`) : '—'}{g && g.head <= -1 && !tail ? <small> TW {cell(g.head)}</small> : null}</td>
                    <td className={`num${stX}`}><b>{cell(s?.cross)}</b>{rw.worst ? <small className="uncertain" title={t('xw.sector', { a: wind?.varFrom ?? '', b: wind?.varTo ?? '', v: Math.round(rw.worst.cross) })}> ≤{Math.round(rw.worst.cross)}</small> : null}</td>
                    <td className={`num${stX}`}>{g ? cell(g.cross) : '—'}{rw.worst?.crossGust ? <small className="uncertain"> ≤{Math.round(rw.worst.crossGust)}</small> : null}</td>
                  </>
                )}
                <td>{s?.side ? t(`xw.${s.side}`) : rw.worst ? rw.worst.sides.map(x => t(`xw.${x}`)).join('/') : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
