// Airport diagram (1.43): runways, taxiways, aprons and terminals (OpenStreetMap), with the NOTAM closures in red
// (in force now), amber dashed (starting within 24 h) or amber dotted (restricted), and the runways in use in blue.
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type WheelEvent as RWheelEvent } from 'react';
import { admClosures, refsOf, runwayIn, runwaysOf, twyLabels, type AdmClosure, type AdmData, type AdmRunway, type AdmWay, type BundledRunway } from '../../shared/aerodrome';
import { useAdm } from '../adm';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { Drawer, Icon, useFmt } from '../ui';

const M_LAT = 110_540;
type Proj = { x: (lon: number) => number; y: (lat: number) => number; box: [number, number, number, number] };

/** Metres east / north of the airport, framed on the runways and taxiways. */
function projection(d: AdmData, lat0: number, lon0: number): Proj {
  const k = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const x = (lon: number) => (lon - lon0) * k, y = (lat: number) => -(lat - lat0) * M_LAT;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const w of d.ways) {
    if (w.k !== 'rwy' && w.k !== 'twy') continue;
    for (let i = 0; i + 1 < w.c.length; i += 2) { const X = x(w.c[i]), Y = y(w.c[i + 1]); x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  }
  if (!Number.isFinite(x0)) { x0 = -2000; x1 = 2000; y0 = -2000; y1 = 2000; }
  const pad = Math.max(150, 0.05 * Math.max(x1 - x0, y1 - y0));
  return { x, y, box: [x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad] };
}
const pathOf = (c: number[], p: Proj, close = false) => {
  let s = '';
  for (let i = 0; i + 1 < c.length; i += 2) s += `${i ? 'L' : 'M'}${p.x(c[i]).toFixed(1)} ${p.y(c[i + 1]).toFixed(1)}`;
  return close ? `${s}Z` : s;
};

/** Runway end designators placed just beyond the ends of each runway as drawn (the "06" end is the south-west one). */
function runwayEnds(rs: AdmRunway[], p: Proj): Array<{ id: string; x: number; y: number }> {
  const out: Array<{ id: string; x: number; y: number }> = [];
  for (const r of rs) {
    const ends = r.name.split(/[;/]/).map(s => s.trim()).filter(Boolean);
    const n = Number.parseInt(ends[0], 10);
    if (!Number.isFinite(n)) continue;
    const th = (n * 10 * Math.PI) / 180, hx = Math.sin(th), hy = -Math.cos(th);
    const [P0, P1] = r.ends.map(e => [p.x(e[0]), p.y(e[1])] as [number, number]);
    const [pLo, pHi] = P0[0] * hx + P0[1] * hy <= P1[0] * hx + P1[1] * hy ? [P0, P1] : [P1, P0];
    const off = 140;
    out.push({ id: ends[0], x: pLo[0] - hx * off, y: pLo[1] - hy * off });
    if (ends[1]) out.push({ id: ends[1], x: pHi[0] + hx * off, y: pHi[1] + hy * off });
  }
  return out;
}


export function AdmSvg({ d, lat0, lon0, closures, inUse, labels = 'auto', zoomable = false, height, bundled }: {
  d: AdmData; lat0: number; lon0: number; closures: AdmClosure[]; inUse: string[]; labels?: 'auto' | 'all'; zoomable?: boolean; height?: number;
  /** the airport's bundled runways, to tell runway extensions from blast pads (see runwaysOf) */
  bundled?: BundledRunway[];
}) {
  const t = useT();
  const p = useMemo(() => projection(d, lat0, lon0), [d, lat0, lon0]);
  const [vb, setVb] = useState(p.box);
  useEffect(() => setVb(p.box), [p]);
  const ref = useRef<SVGSVGElement>(null);
  const [px, setPx] = useState<[number, number]>([600, 300]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPx([el.clientWidth || 600, el.clientHeight || 300]));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // metres per screen pixel; with "meet" the tighter of the two axes sets the scale
  const u = Math.max(vb[2] / Math.max(200, px[0]), vb[3] / Math.max(120, px[1]));
  const inUseN = inUse.map(r => r.replace(/^0(?=\d)/, ''));
  // taxiway label state: closed now beats within 24 h beats restricted
  const closedRefs = useMemo(() => {
    const rank = { now: 3, later: 2, restricted: 1 } as const, m = new Map<string, AdmClosure['state']>();
    for (const c of closures) if (c.kind === 'twy' && (!m.has(c.ref) || rank[c.state] > rank[m.get(c.ref)!])) m.set(c.ref, c.state);
    return m;
  }, [closures]);
  const tl = useMemo(() => twyLabels(d), [d]);
  const rws = useMemo(() => runwaysOf(d, bundled), [d, bundled]);
  const ends = useMemo(() => runwayEnds(rws, p), [rws, p]);
  // a way is in use when the runway it belongs to (untagged extensions included) is
  const usedWay = useMemo(() => new Set(rws.filter(r => runwayIn(r, inUse)).flatMap(r => r.ways)), [rws, inUse]);
  const showAll = labels === 'all' || u < 6;
  // zoom and pan (enlarged view)
  const drag = useRef<{ x: number; y: number; vb: typeof vb } | null>(null);
  const onWheel = (e: RWheelEvent) => {
    if (!zoomable || !ref.current) return;
    const r = ref.current.getBoundingClientRect(), f = e.deltaY > 0 ? 1.2 : 1 / 1.2;
    const mx = vb[0] + ((e.clientX - r.left) / r.width) * vb[2], my = vb[1] + ((e.clientY - r.top) / r.height) * vb[3];
    const w = Math.min(p.box[2] * 1.5, Math.max(150, vb[2] * f)), h = (w / vb[2]) * vb[3];
    setVb([mx - ((mx - vb[0]) / vb[2]) * w, my - ((my - vb[1]) / vb[3]) * h, w, h]);
  };
  const onDown = (e: RPointerEvent) => { if (!zoomable) return; (e.target as Element).setPointerCapture?.(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, vb }; };
  const onMove = (e: RPointerEvent) => {
    if (!drag.current || !ref.current) return;
    const r = ref.current.getBoundingClientRect(), s = drag.current.vb[2] / r.width;
    setVb([drag.current.vb[0] - (e.clientX - drag.current.x) * s, drag.current.vb[1] - (e.clientY - drag.current.y) * s, drag.current.vb[2], drag.current.vb[3]]);
  };
  const fs = 11 * u;
  return (
    <svg ref={ref} className={`adm-svg${zoomable ? ' zoomable' : ''}`} viewBox={vb.join(' ')} preserveAspectRatio="xMidYMid meet" style={height ? { height } : undefined}
      onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => { drag.current = null; }} role="img" aria-label={`${d.icao} airport diagram`}>
      {d.ways.filter(w => w.k === 'apron' && w.area).map((w, i) => <path key={`a${i}`} className="adm-apron" d={pathOf(w.c, p, true)} />)}
      {d.ways.filter(w => w.k === 'term' && w.area).map((w, i) => <path key={`t${i}`} className="adm-term" d={pathOf(w.c, p, true)} />)}
      {d.ways.filter(w => w.k === 'tl').map((w, i) => <path key={`l${i}`} className="adm-tl" d={pathOf(w.c, p)} />)}
      {d.ways.filter(w => w.k === 'twy').map((w, i) => <path key={`w${i}`} className="adm-twy" d={pathOf(w.c, p)}><title>{w.ref ? `TWY ${w.ref}` : 'TWY'}</title></path>)}
      {d.ways.map((w, i) => w.k !== 'rwy' ? null : (
        <path key={`r${i}`} className={`adm-rwy${w.area ? ' area' : ''}${usedWay.has(i) || (w.area && refsOf(w).some(r => r.split('/').some(e => inUseN.includes(e.replace(/^0(?=\d)/, ''))))) ? ' inuse' : ''}`} d={pathOf(w.c, p, w.area)} style={w.area ? undefined : { strokeWidth: Math.max(w.w ?? 45, 4 * u) }}>
          <title>{`RWY ${w.ref}`}</title>
        </path>
      ))}
      {closures.filter(c => c.lines.length).map((c, i) => c.lines.map((ln, j) => (
        <path key={`x${i}-${j}`} className={`adm-x ${c.state}${c.kind === 'rwy' ? ' rwy' : ''}${c.part === 'unplaced' ? ' unplaced' : ''}`} d={pathOf(ln, p)} data-adm-closure={`${c.kind} ${c.ref}`}>
          <title>{`${admWhat(c, t)} — ${c.notam}\n${c.text}`}</title>
        </path>
      )))}
      {tl.filter(l => showAll || closedRefs.has(l.ref)).map(l => (
        <text key={`tl${l.ref}`} className={`adm-tlab${closedRefs.has(l.ref) ? ` closed ${closedRefs.get(l.ref)}` : ''}`} x={p.x(l.at[0])} y={p.y(l.at[1])} style={{ fontSize: fs }} data-adm-twy={l.ref}>{l.ref}</text>
      ))}
      {ends.map(e => <text key={`e${e.id}${e.x}`} className={`adm-rlab${inUseN.includes(e.id.replace(/^0(?=\d)/, '')) ? ' inuse' : ''}`} x={e.x} y={e.y} style={{ fontSize: fs * 1.15 }}>{e.id}</text>)}
    </svg>
  );
}

/** "TWY B between TWY A and TWY C" / "TWY B entre TWY A et TWY C" */
export function admWhat(c: AdmClosure, t: ReturnType<typeof useT>): string {
  const w = c.where ? ` ${c.where.replace(/^BTN /, t('adm.btn.between') + ' ').replace(/ AND /, ` ${t('adm.and')} `).replace(/ OF /, ` ${t('adm.of')} `)}` : '';
  return `${c.kind === 'rwy' ? 'RWY' : 'TWY'} ${c.ref}${w}`;
}

function closureLine(c: AdmClosure, t: ReturnType<typeof useT>, time: (iso: string) => string): string {
  const what = admWhat(c, t);
  const when = c.state === 'now' ? t('adm.st.now', { u: c.end ? time(c.end) : t('adm.untilFurther') })
    : c.state === 'later' ? t('adm.st.later', { s: c.start ? time(c.start) : '?', u: c.end ? time(c.end) : '…' })
    : t('adm.st.restricted');
  const where = !c.lines.length ? ` · ${t('adm.notMapped')}` : c.part === 'unplaced' ? ` · ${t('adm.unplaced')}` : '';
  return `${what} — ${when}${where}`;
}

/** Diagram block of a runway card: the diagram, the closures listed, legend, source; enlarge with zoom and pan. */
export function AdmPanel({ v }: { v: AirportView }) {
  const t = useT();
  const f = useFmt();
  const { state, d, reload } = useAdm(v.ap, true);
  const [big, setBig] = useState(false);
  const now = Date.now();
  const closures = useMemo(() => admClosures(d && d.ways.length ? d : null, v.movement, now, 24, v.ap?.runways), [d, v.movement, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const inUse = [...new Set([...v.arr, ...v.dep])];
  const time = (iso: string) => f.time(iso, v.tz);
  if (!v.ap) return null;
  const legend = (
    <div className="adm-legend small">
      <span><i className="sw now" />{t('adm.lg.now')}</span><span><i className="sw later" />{t('adm.lg.later')}</span>
      <span><i className="sw restricted" />{t('adm.lg.restricted')}</span><span><i className="sw inuse" />{t('adm.lg.inuse')}</span>
    </div>
  );
  return (
    <div className="adm" data-adm={v.icao}>
      <div className="adm-h">
        <span className="eyebrow">{t('adm.title')}</span>
        {d && d.ways.length > 0 && <button className="btn btn-sm btn-quiet" onClick={() => setBig(true)} data-adm-big><Icon.expand />{t('adm.enlarge')}</button>}
      </div>
      {state === 'loading' && !d?.ways.length && <p className="small muted">{t('adm.loading')}</p>}
      {state === 'empty' && <p className="small note warn" data-adm-err>{t('adm.none', { e: d?.error ?? '' })} <button className="linkish" onClick={reload}>{t('adm.retry')}</button></p>}
      {d && d.ways.length > 0 && <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={closures} inUse={inUse} bundled={v.ap.runways} />}
      {d && d.ways.length > 0 && legend}
      {closures.length > 0 ? (
        <ul className="adm-list small" data-adm-list>
          {closures.map((c, i) => <li key={i} className={`st-${c.state}`} title={c.text}><i className={`sw ${c.state}`} />{closureLine(c, t, time)} <span className="muted mono">{c.notam}</span></li>)}
        </ul>
      ) : d && <p className="small muted" data-adm-none>{t('adm.noClosure')}</p>}
      {d && <p className="small muted adm-src">{t('adm.src', { d: d.fetchedAt.slice(0, 10) })}{d.error ? ` · ${t('adm.stale')}` : ''}</p>}
      {big && d && (
        <Drawer title={`${v.icao} — ${t('adm.title')}`} onClose={() => setBig(false)} wide>
          <p className="small muted">{t('adm.zoomHint')}</p>
          <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={closures} inUse={inUse} bundled={v.ap.runways} labels="all" zoomable height={Math.round(window.innerHeight * 0.68)} />
          {legend}
          {closures.length > 0 && <ul className="adm-list small">{closures.map((c, i) => <li key={i} className={`st-${c.state}`}><i className={`sw ${c.state}`} />{closureLine(c, t, time)} <span className="muted mono">{c.notam}</span><br /><span className="muted mono adm-ntext">{c.text}</span></li>)}</ul>}
        </Drawer>
      )}
    </div>
  );
}
