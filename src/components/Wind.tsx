// Runway + wind graphic (true-north-up geometry from threshold coordinates) and crosswind comparison.
import { useMemo, type ReactNode } from 'react';
import type { Wind } from '../../shared/types';
import { norm360, runwayWind, type RunwayWind } from '../../shared/wind';
import { allEnds, displayHeading, findEnd, fmtHdg, type Airport } from '../airports';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { Icon, Seg } from '../ui';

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
export function XwSummary({ rw, tail, allEnds, obsLabel }: { rw: RunwayWind | null; tail: RunwayWind[]; allEnds: boolean; obsLabel?: ReactNode }) {
  const t = useT();
  const tw = maxTail(tail);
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
      <span className="chev"><Icon.chevron /></span>
    </>
  );
}

/** Inline crosswind detail: runway/wind graphic (tap a runway), comparison table, reference and criteria note. */
export function CrosswindDetail({ v, wind, caption, note }: { v: AirportView; wind: Wind | null; caption: string; note?: ReactNode }) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const setPref = usePersist(s => s.setPref);
  const sel = useLive(s => s.ui.rwySel[v.icao]) ?? v.worstXw?.runway ?? v.inUse[0] ?? null;
  const setSel = (r: string) => useLive.getState().setUi({ rwySel: { ...useLive.getState().ui.rwySel, [v.icao]: r } });
  const end = sel && v.ap ? v.ap.runways.flatMap(r => r.ends).find(e => e.id === sel) : null;
  return (
    <div className="xw-wrap">
      <div>
        <RunwayWindDiagram ap={v.ap} wind={wind} selected={sel} inUse={v.inUse} onSelect={setSel} caption={caption} />
        <p className="small muted center">{t('xw.tapRunway')}</p>
      </div>
      <div>
        <div className="xw-head">
          <Seg label={t('xw.ref')} small value={magnetic ? 'M' : 'T'} onChange={x => setPref('magnetic', x === 'M')} options={[{ v: 'M', label: t('xw.mag') }, { v: 'T', label: t('xw.true') }]} />
          {note}
        </div>
        {!v.windsInUse && <p className="note">{t('xw.allEnds')}</p>}
        <CrosswindTable ap={v.ap} wind={wind} inUse={v.inUse} selected={sel} onSelect={setSel} />
        <details className="disc">
          <summary><Icon.chevron />{t('xw.criteria')}</summary>
          <div className="disc-b small">
            <p>{t('xw.criteriaText')}</p>
            <p>{t('xw.geomNote', { v: v.ap ? `${Math.abs(v.ap.magVar).toFixed(1)}°${v.ap.magVar < 0 ? 'W' : 'E'}` : '—' })}</p>
            {end?.hdgTrue != null && <p className="mono">{sel}: {end.hdgTrue.toFixed(1)}°T / {fmtHdg(displayHeading(end.hdgTrue, v.ap, true))}°M · {end.hdgSrc}</p>}
            <p className="mono">{windLabel(wind, v.ap, magnetic, t)}</p>
          </div>
        </details>
      </div>
    </div>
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
  const beam = (() => {
    if (!wind || wind.missing || wind.calm || wind.variable || wind.dir == null) return null;
    const half = wind.varFrom != null && wind.varTo != null ? Math.max(5, norm360(wind.varTo - wind.varFrom) / 2) : 5;
    const mid = wind.varFrom != null && wind.varTo != null ? norm360(wind.varFrom + norm360(wind.varTo - wind.varFrom) / 2) : wind.dir;
    const len = Math.min(ringR - 6, 40 + wind.speed * 4);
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
            {beam.g && <polygon points={`${beam.a.join(',')} ${beam.b.join(',')} ${beam.g.join(',')}`} className="beam-gust" />}
            <polygon points={`${beam.a.join(',')} ${beam.b.join(',')} ${beam.tip.join(',')}`} className="beam-core" />
          </g>
        )}
        {wind?.variable && <circle cx={C} cy={C} r={ringR - 5} className="vrb" />}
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
        {wind?.calm && <text x={C} y={C + 4} className="center-note strong">{t('xw.calm')}</text>}
      </svg>
      {!bare && <figcaption>
        <span className="windtxt">{windLabel(wind, ap, magnetic, t)}</span>
        <span className="muted">{magnetic ? t('xw.mag') : t('xw.true')}{caption ? ` · ${caption}` : ''}</span>
      </figcaption>}
    </figure>
  );
}

export function CrosswindTable({ ap, wind, inUse, selected, onSelect }: { ap: Airport | null; wind: Wind | null; inUse: string[]; selected: string | null; onSelect: (r: string) => void }) {
  const t = useT();
  const magnetic = usePersist(s => s.prefs.magnetic);
  const ids = inUse.length ? inUse : allEnds(ap).map(e => e.end.id);
  const rows = ids.map(id => { const f = findEnd(ap, id); return { id, f, rw: runwayWind(wind, id, f?.end.hdgTrue ?? null) }; });
  const cell = (v: number | undefined | null) => (v == null ? '—' : String(Math.round(Math.abs(v))));
  return (
    <div className="scroll">
      <table className="xwtab">
        <thead>
          <tr><th>{t('xw.rwy')}</th><th className="num">{magnetic ? 'M' : 'T'}°</th><th className="num">{t('xw.head')}/{t('xw.tail')}</th><th className="num">{t('xw.cross')}</th><th className="num">{t('xw.gustCol')}</th><th>{t('xw.side')}</th></tr>
        </thead>
        <tbody>
          {rows.map(({ id, f, rw }) => {
            const s = rw.sustained, g = rw.gust;
            const tail = s && s.head <= -1;
            return (
              <tr key={id} className={`${selected === id ? 'sel' : ''}${inUse.includes(id) ? ' use' : ''}`} onClick={() => onSelect(id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onSelect(id); }} aria-selected={selected === id}>
                <td><b className="mono">{id}</b>{inUse.includes(id) && <span className="use-dot" title={t('xw.inUse')} />}</td>
                <td className="num mono">{f?.end.hdgTrue != null ? fmtHdg(displayHeading(f.end.hdgTrue, ap, magnetic)) : '—'}</td>
                {rw.uncertainty === 'variable' ? (
                  <td className="num uncertain" colSpan={3}>{t('xw.variable', { v: Math.round(rw.worst!.cross) })}</td>
                ) : rw.uncertainty === 'no-geometry' || rw.uncertainty === 'missing' ? (
                  <td className="num muted" colSpan={3}>{rw.uncertainty === 'missing' ? t('xw.noWind') : t('xw.noGeom')}</td>
                ) : (
                  <>
                    <td className={`num${tail ? ' tw' : ''}`}>{s ? (tail ? `TW ${cell(s.head)}` : `${cell(s.head)}`) : '—'}{g && g.head <= -1 && !tail ? <small> TW {cell(g.head)}</small> : null}</td>
                    <td className="num"><b>{cell(s?.cross)}</b>{rw.worst ? <small className="uncertain" title={t('xw.sector', { a: wind?.varFrom ?? '', b: wind?.varTo ?? '', v: Math.round(rw.worst.cross) })}> ≤{Math.round(rw.worst.cross)}</small> : null}</td>
                    <td className="num">{g ? cell(g.cross) : '—'}{rw.worst?.crossGust ? <small className="uncertain"> ≤{Math.round(rw.worst.crossGust)}</small> : null}</td>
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
