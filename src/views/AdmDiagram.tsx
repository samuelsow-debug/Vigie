// Airport diagram (1.43, redrawn in 1.57): pavement to scale — runways, every taxiway and taxilane, aprons,
// buildings, stands and holding positions (OpenStreetMap) — with a sign on every named taxiway, the NOTAM closures
// in plain colour (no stripes): red in force now, amber starting within 24 h, amber edges only for a restricted
// stretch; the runways in use in blue. Pinch, scroll or use the buttons to zoom; drag to move.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { ADM_WIDTH, admClosures, admClosuresAtTime, inRing, refsOf, runwayIn, runwayNamed, runwaysOf, type AdmClosure, type AdmData, type AdmRunway, type AdmWay, type BundledRunway } from '../../shared/aerodrome';
import { ADM_TEXT, admBox, admExtent, admLabels, admNaming, admProj, admTaxiways, admWaysOf, type AdmLabel, type AdmProj } from '../../shared/admDraw';
import { nextChartDay } from '../../shared/admFix';
import { useAdm } from '../adm';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { Drawer, Icon, useFmt } from '../ui';

const n1 = (v: number) => v.toFixed(1);
const pathOf = (c: number[], p: AdmProj, close = false) => {
  let s = '';
  for (let i = 0; i + 1 < c.length; i += 2) s += `${i ? 'L' : 'M'}${n1(p.x(c[i]))} ${n1(p.y(c[i + 1]))}`;
  return close ? `${s}Z` : s;
};
const areaOf = (w: AdmWay, p: AdmProj) => pathOf(w.c, p, true) + (w.h ?? []).map(h => pathOf(h, p, true)).join('');

/** Everything that does not change with the scale: one path per layer, so that zooming only moves the frame. */
function geometry(d: AdmData, p: AdmProj) {
  const all = (f: (w: AdmWay) => boolean, path: (w: AdmWay) => string) => d.ways.filter(f).map(path).join('');
  const byWidth = (k: 'twy' | 'tl') => {
    const m = new Map<number, string>();
    for (const w of d.ways) if (w.k === k && !w.area && w.c.length >= 4) m.set(w.w ?? ADM_WIDTH[k], (m.get(w.w ?? ADM_WIDTH[k]) ?? '') + pathOf(w.c, p));
    return [...m];
  };
  const line = (k: AdmWay['k']) => (w: AdmWay) => w.k === k && !w.area && w.c.length >= 4;
  const at = (w: AdmWay): [number, number] => [p.x(w.c[0]), p.y(w.c[1])];
  return {
    bound: all(w => w.k === 'bound', w => areaOf(w, p)),
    apron: all(w => w.k === 'apron' && !!w.area, w => areaOf(w, p)),
    pave: all(w => w.k === 'pave' && !!w.area, w => areaOf(w, p)),
    twy: byWidth('twy'), tl: byWidth('tl'),
    twyLine: all(line('twy'), w => pathOf(w.c, p)), tlLine: all(line('tl'), w => pathOf(w.c, p)),
    stopArea: all(w => w.k === 'stop' && !!w.area, w => areaOf(w, p)),
    stop: d.ways.filter(line('stop')).map(w => ({ d: pathOf(w.c, p), w: w.w ?? ADM_WIDTH.rwy })),
    stands: all(line('stand'), w => pathOf(w.c, p)),
    holdRwy: all(w => w.k === 'hold' && w.t === 'r' && w.c.length >= 4, w => pathOf(w.c, p)),
    hold: all(w => w.k === 'hold' && w.t !== 'r' && w.c.length >= 4, w => pathOf(w.c, p)),
    buildings: d.ways.filter(w => (w.k === 'term' || w.k === 'bldg') && w.area).map(w => ({ d: areaOf(w, p), k: w.k, name: w.name })),
    heliArea: all(w => w.k === 'heli' && !!w.area, w => areaOf(w, p)),
    heli: d.ways.filter(w => w.k === 'heli').map(w => { let x = 0, y = 0; const n = w.c.length / 2; for (let i = 0; i + 1 < w.c.length; i += 2) { x += p.x(w.c[i]); y += p.y(w.c[i + 1]); } return [x / n, y / n] as [number, number]; }),
    towers: d.ways.filter(w => w.k === 'twr').map(at),
    count: { twy: d.ways.filter(line('twy')).length, tl: d.ways.filter(line('tl')).length, apron: d.ways.filter(w => w.k === 'apron').length, hold: d.ways.filter(w => w.k === 'hold').length, stand: d.ways.filter(w => w.k === 'stand').length },
  };
}

type View = { cx: number; cy: number; u: number };
/** Drawing order of the closures: the ones in force now last, on top. */
const RANK = { restricted: 0, later: 1, now: 2 } as const;
/** Margin (px) kept around the airport when it is shown whole: room for the runway-end names. */
const EDGE = 26;
/** Scale steps for the names: a quarter of an octave, so the names are set again only now and then while zooming. */
const step = (u: number) => 2 ** (Math.ceil(Math.log2(u) * 4) / 4);

/** The pavement and buildings: drawn once, restyled only when the scale moves to another step. */
const Ground = memo(function Ground({ g, u }: { g: ReturnType<typeof geometry>; u: number }) {
  const wide = (m: number, px: number) => ({ strokeWidth: Math.max(m, px * u) });
  return (
    <g>
      {g.bound && <path className="adm-bound" d={g.bound} fillRule="evenodd" />}
      {g.apron && <path className="adm-apron" d={g.apron} fillRule="evenodd" />}
      {g.pave && <path className="adm-pave" d={g.pave} fillRule="evenodd" />}
      {g.stopArea && <path className="adm-stop area" d={g.stopArea} />}
      {g.stop.map((s, i) => <path key={`s${i}`} className="adm-stop" d={s.d} style={wide(s.w, 4)} />)}
      {g.tl.map(([w, d]) => <path key={`l${w}`} className="adm-tl" d={d} style={wide(w, 2.2)} />)}
      {g.twy.map(([w, d]) => <path key={`w${w}`} className="adm-twy" d={d} style={wide(w, 3)} />)}
    </g>
  );
});
const Detail = memo(function Detail({ g, u }: { g: ReturnType<typeof geometry>; u: number }) {
  return (
    <g>
      {u <= 4.2 && g.tlLine && <path className="adm-cl tl" d={g.tlLine} />}
      {u <= 7 && g.twyLine && <path className="adm-cl" d={g.twyLine} />}
      {u <= 2.6 && g.stands && <path className="adm-stand" d={g.stands} />}
      {u <= 3.4 && g.hold && <><path className="adm-hold case" d={g.hold} /><path className="adm-hold" d={g.hold} /></>}
      {u <= 3.4 && g.holdRwy && <><path className="adm-hold case" d={g.holdRwy} /><path className="adm-hold rwy" d={g.holdRwy} /></>}
      {g.buildings.map((b, i) => <path key={`b${i}`} className={b.k === 'term' ? 'adm-term' : 'adm-bldg'} d={b.d} fillRule="evenodd">{b.name ? <title>{b.name}</title> : null}</path>)}
      {g.heliArea && <path className="adm-heli" d={g.heliArea} />}
      {u <= 3 && g.heli.map(([x, y], i) => <text key={`h${i}`} className="adm-heli-h" x={x} y={y} style={{ fontSize: Math.max(9 * u, 9) }}>H</text>)}
      {g.towers.map(([x, y], i) => <path key={`t${i}`} className="adm-twr" d={`M${x} ${y - 7 * u}L${x + 6 * u} ${y + 5 * u}L${x - 6 * u} ${y + 5 * u}Z`}><title>TWR</title></path>)}
    </g>
  );
});

export function AdmSvg({ d, lat0, lon0, closures, inUse, zoomable = false, height, bundled, onOpen, focus = null }: {
  d: AdmData; lat0: number; lon0: number; closures: AdmClosure[]; inUse: string[]; zoomable?: boolean; height?: number;
  /** the airport's bundled runways, to tell runway extensions from blast pads (see runwaysOf) */
  bundled?: BundledRunway[];
  /** the small diagram of the card opens the large one when touched */
  onOpen?: () => void;
  /** a taxiway to light up and bring into view ('' = the taxiways mapped without a name) */
  focus?: string | null;
}) {
  const t = useT();
  const p = useMemo(() => admProj(lat0, lon0), [lat0, lon0]);
  const box = useMemo(() => admBox(d, p), [d, p]);
  const g = useMemo(() => geometry(d, p), [d, p]);
  const rws = useMemo(() => runwaysOf(d, bundled), [d, bundled]);
  const ref = useRef<SVGSVGElement>(null);
  const [px, setPx] = useState<[number, number]>([600, height ?? 320]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setPx(([w, h]) => { const nw = el.clientWidth || 600, nh = el.clientHeight || 320; return nw === w && nh === h ? [w, h] : [nw, nh]; });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // the whole airport in the frame, until the user zooms or moves
  const fit = useMemo<View>(() => ({ cx: box[0] + box[2] / 2, cy: box[1] + box[3] / 2, u: Math.max(box[2] / Math.max(80, px[0] - 2 * EDGE), box[3] / Math.max(80, px[1] - 2 * EDGE)) }), [box, px]);
  const [own, setOwn] = useState<View | null>(null);
  useEffect(() => setOwn(null), [d]);
  const v = own ?? fit;
  const cur = useRef(v); cur.current = v;
  const lim = useRef({ fit, box }); lim.current = { fit, box };
  const clamp = (x: View): View => {
    const { fit: f, box: b } = lim.current, u = Math.min(f.u * 1.15, Math.max(0.12, x.u));
    return { u, cx: Math.min(b[0] + b[2], Math.max(b[0], x.cx)), cy: Math.min(b[1] + b[3], Math.max(b[1], x.cy)) };
  };
  /** Zoom by a factor around a point of the diagram (pixels from its top-left corner). */
  const zoomAt = (x: number, y: number, f: number) => {
    const c = cur.current, el = ref.current, w = el?.clientWidth || px[0], h = el?.clientHeight || px[1], u = clamp({ ...c, u: c.u * f }).u;
    const wx = c.cx + (x - w / 2) * c.u, wy = c.cy + (y - h / 2) * c.u;
    setOwn(clamp({ cx: wx - (x - w / 2) * u, cy: wy - (y - h / 2) * u, u }));
  };
  // one finger or the mouse moves, two fingers zoom about their middle
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const base = useRef<{ v: View; x: number; y: number; d: number } | null>(null);
  const tap = useRef<{ t: number; x: number; y: number; moved: boolean; mouse: boolean; last?: { t: number; x: number; y: number } }>({ t: 0, x: 0, y: 0, moved: false, mouse: true });
  const middle = () => { const a = [...ptrs.current.values()]; return { x: a.reduce((s, q) => s + q.x, 0) / a.length, y: a.reduce((s, q) => s + q.y, 0) / a.length, d: a.length > 1 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0 }; };
  const rebase = () => { base.current = ptrs.current.size ? { v: cur.current, ...middle() } : null; };
  const onDown = (e: RPointerEvent) => {
    if (!zoomable) return;
    ref.current?.setPointerCapture?.(e.pointerId);
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 1) tap.current = { ...tap.current, t: Date.now(), x: e.clientX, y: e.clientY, moved: false, mouse: e.pointerType === 'mouse' };
    rebase();
  };
  const onMove = (e: RPointerEvent) => {
    if (!ptrs.current.has(e.pointerId) || !base.current || !ref.current) return;
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = base.current, m = middle(), r = ref.current.getBoundingClientRect();
    if (Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) > 6 || ptrs.current.size > 1) tap.current.moved = true;
    const u = clamp({ ...b.v, u: b.d && m.d ? (b.v.u * b.d) / m.d : b.v.u }).u;
    const wx = b.v.cx + (b.x - r.left - r.width / 2) * b.v.u, wy = b.v.cy + (b.y - r.top - r.height / 2) * b.v.u;
    setOwn(clamp({ cx: wx - (m.x - r.left - r.width / 2) * u, cy: wy - (m.y - r.top - r.height / 2) * u, u }));
  };
  const onUp = (e: RPointerEvent) => {
    if (!ptrs.current.delete(e.pointerId)) return;
    rebase();
    // two quick taps of a finger zoom in (a mouse double-click is handled below; the browser's own double-click
    // after two taps is left aside there)
    if (e.pointerType !== 'mouse' && !ptrs.current.size && !tap.current.moved && Date.now() - tap.current.t < 300 && ref.current) {
      const l = tap.current.last, now = Date.now();
      if (l && now - l.t < 350 && Math.hypot(l.x - e.clientX, l.y - e.clientY) < 40) { const r = ref.current.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, 0.5); tap.current.last = undefined; }
      else tap.current.last = { t: now, x: e.clientX, y: e.clientY };
    }
  };
  useEffect(() => {
    const el = ref.current;
    if (!el || !zoomable) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(Math.max(-120, Math.min(120, e.deltaY)) * 0.0018)); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomable]); // eslint-disable-line react-hooks/exhaustive-deps

  // the taxiway picked in the list: lit up, and brought into view with some room around it
  const lit = useMemo(() => (focus == null ? '' : admWaysOf(d, focus).map(w => pathOf(w.c, p)).join('')), [d, p, focus]);
  useEffect(() => {
    const b = focus == null || !zoomable ? null : admExtent(d, p, focus);
    if (!b) return;
    const w = ref.current?.clientWidth || px[0], h = ref.current?.clientHeight || px[1];
    setOwn(clamp({ cx: b[0] + b[2] / 2, cy: b[1] + b[3] / 2, u: Math.max(1.2, b[2] / Math.max(80, w - 260), b[3] / Math.max(80, h - 220)) }));
  }, [focus, d]); // eslint-disable-line react-hooks/exhaustive-deps

  const u = v.u, uq = step(u);
  const vb = [v.cx - (px[0] * u) / 2, v.cy - (px[1] * u) / 2, px[0] * u, px[1] * u];
  const inUseN = inUse.map(r => r.replace(/^0(?=\d)/, ''));
  // sign state of a taxiway: closed now beats within 24 h beats restricted
  const closedRefs = useMemo(() => {
    const rank = { now: 3, later: 2, restricted: 1 } as const, m = new Map<string, AdmClosure['state']>();
    for (const c of closures) {
      const state = c.part === 'unplaced' ? 'restricted' : c.state;
      if (c.kind === 'twy' && (!m.has(c.ref) || rank[state] > rank[m.get(c.ref)!])) m.set(c.ref, state);
    }
    return m;
  }, [closures]);
  const apron = t('adm.apron');
  const labels = useMemo(() => admLabels(d, p, uq, rws, { apron }), [d, p, uq, rws, apron]);
  // a way is in use when the runway it belongs to (untagged extensions included) is
  const usedWay = useMemo(() => {
    const used = rws.filter(r => runwayIn(r, inUse)), s = new Set(used.flatMap(r => r.ways));
    // a runway also mapped as an area (its exact pavement) follows the runway whose middle it holds
    d.ways.forEach((w, i) => { if (w.k === 'rwy' && w.area && used.some(r => inRing((r.ends[0][0] + r.ends[1][0]) / 2, (r.ends[0][1] + r.ends[1][1]) / 2, w.c))) s.add(i); });
    return s;
  }, [d, rws, inUse]);
  const m = 60 * u, seen = (l: AdmLabel) => l.x > vb[0] - m && l.x < vb[0] + vb[2] + m && l.y > vb[1] - m && l.y < vb[1] + vb[3] + m;
  const widthOf = (c: AdmClosure) => (c.kind === 'rwy' ? Math.max(ADM_WIDTH.rwy, 8 * u) : Math.max(ADM_WIDTH.twy, 4.5 * u));
  // closures in plain colour, no stripes: red closed now, amber closing within 24 h, drawn over the pavement (the
  // red last, on top); restricted or unlocated partial stretches keep their pavement and get amber edges
  const marks = useMemo(() => closures.map((c, i) => ({ c, i })).filter(x => x.c.lines.length).sort((a, b) => RANK[a.c.state] - RANK[b.c.state]), [closures]);
  const mark = ({ c, i }: { c: AdmClosure; i: number }) => c.lines.map((ln, j) => {
    const d = pathOf(ln, p), w = widthOf(c), cls = `adm-x ${c.state}${c.kind === 'rwy' ? ' rwy' : ''}${c.part === 'unplaced' ? ' unplaced' : ''}`;
    const title = <title>{`${admWhat(c, t)} — ${c.notam}${c.scheduleUnknown ? `\n${t('adm.scheduleUnknown')}` : ''}${c.part === 'unplaced' ? `\n${t('adm.unplaced')}` : ''}\n${c.text}`}</title>;
    if (c.state !== 'restricted' && c.part !== 'unplaced') return <path key={`x${i}-${j}`} className={cls} d={d} style={{ strokeWidth: w }} data-adm-closure={`${c.kind} ${c.ref}`}>{title}</path>;
    const used = c.kind === 'rwy' && !!runwayNamed(rws, c.ref) && runwayIn(runwayNamed(rws, c.ref)!, inUse);
    return (
      <g key={`x${i}-${j}`}>
        <path className={cls} d={d} style={{ strokeWidth: w + 2 * Math.max(c.kind === 'rwy' ? 9 : 6, 2.4 * u), ...(c.part === 'unplaced' ? { strokeDasharray: `${6 * u} ${4 * u}` } : {}) }} data-adm-closure={`${c.kind} ${c.ref}`}>{title}</path>
        <path className={`adm-x-in${c.kind === 'rwy' ? ` rwy${used ? ' inuse' : ''}` : ''}`} d={d} style={{ strokeWidth: w }} />
      </g>
    );
  });
  const edged = (kind: AdmClosure['kind']) => marks.filter(x => (x.c.state === 'restricted' || x.c.part === 'unplaced') && x.c.kind === kind).map(mark);
  const shown = labels.filter(seen);
  const svg = (
    <svg ref={ref} className={`adm-svg${zoomable ? ' zoomable' : onOpen ? ' opens' : ''}`} viewBox={vb.map(n1).join(' ')} preserveAspectRatio="xMidYMid meet" style={height ? { height } : undefined}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onDoubleClick={e => { if (!zoomable || !ref.current || !tap.current.mouse) return; const r = ref.current.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, e.shiftKey ? 2 : 0.5); }}
      onClick={onOpen} role="img" aria-label={`${d.icao} ${t('adm.title')}`}
      data-adm-scale={u.toFixed(2)} data-adm-twy={g.count.twy} data-adm-tl={g.count.tl} data-adm-aprons={g.count.apron} data-adm-holds={g.count.hold} data-adm-stands={g.count.stand}>
      <Ground g={g} u={uq} />
      {edged('twy')}
      {[true, false].map(area => d.ways.map((w, i) => w.k !== 'rwy' || !!w.area !== area || w.c.length < 4 ? null : (
        <path key={`r${i}`} className={`adm-rwy${w.area ? ' area' : ''}${usedWay.has(i) || (w.area && refsOf(w).some(r => r.split('/').some(e => inUseN.includes(e.replace(/^0(?=\d)/, ''))))) ? ' inuse' : ''}`} d={w.area ? areaOf(w, p) : pathOf(w.c, p)} style={w.area ? undefined : { strokeWidth: Math.max(w.w ?? ADM_WIDTH.rwy, 5 * u) }}>
          <title>{`RWY ${w.ref || rws.find(r => r.ways.includes(i))?.name || ''}`}</title>
        </path>
      )))}
      {edged('rwy')}
      {u <= 7 && rws.map((r, i) => <path key={`c${i}`} className="adm-rcl" d={`M${n1(p.x(r.ends[0][0]))} ${n1(p.y(r.ends[0][1]))}L${n1(p.x(r.ends[1][0]))} ${n1(p.y(r.ends[1][1]))}`} style={{ strokeWidth: Math.max(1.2, 1.1 * u) }} />)}
      {lit && <path className="adm-focus" d={lit} style={{ strokeWidth: Math.max(ADM_WIDTH.twy * 0.8, 5 * u) }} data-adm-focus={focus} />}
      <Detail g={g} u={uq} />
      {marks.filter(x => x.c.state !== 'restricted' && x.c.part !== 'unplaced').map(mark)}
      {shown.map((l, i) => (l.ax == null || l.ay == null ? null : (
        <g key={`ld${l.text}${i}`} className="adm-lead" transform={`translate(${n1(l.x)} ${n1(l.y)}) scale(${u.toFixed(4)})`}>
          <line className="case" x2={n1((l.ax - l.x) / u)} y2={n1((l.ay - l.y) / u)} /><line x2={n1((l.ax - l.x) / u)} y2={n1((l.ay - l.y) / u)} /><circle cx={n1((l.ax - l.x) / u)} cy={n1((l.ay - l.y) / u)} r={2} />
        </g>
      )))}
      {shown.map((l, i) => <Name key={`${l.kind}${l.text}${i}`} l={l} u={u} state={l.kind === 'twy' || l.kind === 'tl' ? closedRefs.get(l.text) : undefined} inUse={l.kind === 'rwy' && inUseN.includes(l.text.replace(/^0(?=\d)/, ''))} lit={focus != null && focus !== '' && (l.kind === 'twy' || l.kind === 'tl') && l.text === focus} />)}
    </svg>
  );
  if (!zoomable) return svg;
  const mid = (f: number) => zoomAt((ref.current?.clientWidth || px[0]) / 2, (ref.current?.clientHeight || px[1]) / 2, f);
  return (
    <div className="adm-view">
      {svg}
      <div className="adm-ctl">
        <button className="adm-zb" onClick={() => mid(1 / 1.6)} aria-label={t('adm.zoomIn')} title={t('adm.zoomIn')} data-adm-zoom="in"><Icon.plus /></button>
        <button className="adm-zb" onClick={() => mid(1.6)} aria-label={t('adm.zoomOut')} title={t('adm.zoomOut')} data-adm-zoom="out"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M3 8h10" /></svg></button>
        <button className="adm-zb" onClick={() => setOwn(null)} disabled={!own} aria-label={t('adm.zoomFit')} title={t('adm.zoomFit')} data-adm-zoom="fit"><Icon.expand /></button>
      </div>
    </div>
  );
}

/** One name, at a constant size on the screen whatever the scale (a sign set beside its taxiway is tied to it by a leader, drawn under all the signs). */
function Name({ l, u, state, inUse, lit }: { l: AdmLabel; u: number; state?: AdmClosure['state']; inUse?: boolean; lit?: boolean }) {
  const sign = l.kind === 'twy' || l.kind === 'tl' || l.kind === 'rwy';
  const cls = l.kind === 'rwy' ? `adm-rlab${inUse ? ' inuse' : ''}` : l.kind === 'twy' || l.kind === 'tl' ? `adm-tlab${l.kind === 'tl' ? ' lane' : ''}${state ? ` closed ${state}` : ''}${lit ? ' lit' : ''}` : `adm-nlab ${l.kind}`;
  const font = l.kind === 'rwy' ? ADM_TEXT.rwy.font : sign ? ADM_TEXT.twy.font : l.kind === 'area' || l.kind === 'lane' ? ADM_TEXT.name.font : ADM_TEXT.stand.font;
  return (
    <g className={cls} transform={`translate(${n1(l.x)} ${n1(l.y)}) scale(${u.toFixed(4)})`} {...(l.kind === 'twy' || l.kind === 'tl' ? { 'data-adm-twy': l.text } : {})}>
      {sign && <rect x={-l.w / 2} y={-l.h / 2} width={l.w} height={l.h} rx={l.kind === 'rwy' ? 3 : 2} />}
      <text style={{ fontSize: font }} y={0.5}>{l.text}</text>
    </g>
  );
}

/** "TWY B between TWY A and TWY C" / "TWY B entre TWY A et TWY C" */
export function admWhat(c: AdmClosure, t: ReturnType<typeof useT>): string {
  const w = c.where ? ` ${c.where.replace(/^BTN /, t('adm.btn.between') + ' ').replace(/ AND /, ` ${t('adm.and')} `).replace(/ OF /, ` ${t('adm.of')} `)}` : '';
  return `${c.kind === 'rwy' ? 'RWY' : 'TWY'} ${c.ref}${w}`;
}

function closureLine(c: AdmClosure, t: ReturnType<typeof useT>, time: (iso: string) => string, atTime = false): string {
  const what = admWhat(c, t);
  const when = c.scheduleUnknown ? t('adm.scheduleUnknown')
    : c.state === 'now' ? t(atTime ? 'adm.st.at' : 'adm.st.now', { u: c.end ? time(c.end) : t('adm.untilFurther') })
    : c.state === 'later' ? t('adm.st.later', { s: c.start ? time(c.start) : '?', u: c.end ? time(c.end) : '…' })
    : t('adm.st.restricted');
  const where = !c.lines.length ? ` · ${t('adm.notMapped')}` : c.part === 'unplaced' ? ` · ${t('adm.unplaced')}` : '';
  return `${what} — ${when}${where}`;
}

/**
 * Optional diagram beside the NOTAM timeline. Only the closures at `at` are drawn, from the airport's full
 * movement notices (not the timeline's display filters). The same SVG stays mounted while scrubbing, keeping
 * the user's zoom and position. ATIS runway usage is deliberately omitted: it is not a forecast or an archive.
 */
export function AdmAtTime({ v, at, now, onOpenNotam }: {
  v: AirportView; at: number; now: number; onOpenNotam?: (id: string) => void;
}) {
  const t = useT();
  const f = useFmt();
  const { state, d: loaded, reload } = useAdm(v.ap, true);
  // useAdm can still hold the previous airport while another loads. Never place this airport's closures on it.
  const d = loaded?.icao === v.icao ? loaded : null;
  const closures = useMemo(() => admClosuresAtTime(d?.ways.length ? d : null, v.movement, at, v.ap?.runways), [d, v.movement, at, v.ap?.runways]);
  const time = (iso: string) => `${f.timeDay(iso, v.tz, new Date(at).toISOString())}${f.mode === 'local' ? ` ${f.zone(iso, v.tz)}` : ''}`;
  const noNotams = v.notamIssue && !v.notamIssue.since;
  if (!v.ap) return null;
  return (
    <div className="adm adm-at-time" data-adm-at={v.icao} data-adm-time={at} data-adm-live={at === now ? 'true' : 'false'}>
      {v.notamIssue && <p className="small note warn" role="status" title={v.notamIssue.error} data-adm-notam-issue={noNotams ? 'none' : 'kept'}>
        {v.notamIssue.since ? t('rw.notamKept', { t: f.timeZ(v.notamIssue.since, v.tz) }) : t('rw.notamNone')}
      </p>}
      {!d?.ways.length && state !== 'empty' && <p className="small muted">{t('adm.loading')}</p>}
      {state === 'empty' && <p className="small note warn" data-adm-err>{t('adm.none', { e: d?.error ?? '' })} <button className="linkish" onClick={reload}>{t('adm.retry')}</button></p>}
      {!!d?.ways.length && <>
        <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={closures} inUse={[]} bundled={v.ap.runways} zoomable />
        <div className="adm-legend small">
          <span><i className="sw now" />{t('adm.lg.at')}</span>
          <span><i className="sw restricted" />{t('adm.lg.restricted')}</span>
          {closures.some(c => c.scheduleUnknown) && <span><i className="sw restricted" />{t('adm.lg.uncertain')}</span>}
          {closures.some(c => c.part === 'unplaced') && <span><i className="sw unplaced" />{t('adm.lg.unplaced')}</span>}
        </div>
      </>}
      {closures.length > 0 ? <ul className="adm-list adm-at-list small" data-adm-list>
        {closures.map((c, i) => <li key={`${c.notam}-${c.kind}-${c.ref}-${i}`} className={`st-${c.state}`} title={c.text} data-adm-schedule-unknown={c.scheduleUnknown ? 'true' : undefined}>
          <i className={`sw ${c.part === 'unplaced' ? 'unplaced' : c.state}`} />{closureLine(c, t, time, true)}{' '}
          {onOpenNotam ? <button className="linkish mono" onClick={() => onOpenNotam(c.notam)}>{c.notam}</button> : <span className="muted mono">{c.notam}</span>}
        </li>)}
      </ul> : d && !noNotams && <p className="small muted" data-adm-none>{t('adm.noClosureAt')}</p>}
      {d && <p className="small muted adm-src">{t('adm.src', { d: d.fetchedAt.slice(0, 10) })}{d.error ? ` · ${t('adm.stale')}` : ''}</p>}
    </div>
  );
}

/** Height left for the large diagram between what is above it in the drawer and the legend under it. */
function useRoom(deps: unknown[]) {
  const holder = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(() => Math.max(300, Math.round(window.innerHeight - 250)));
  useLayoutEffect(() => {
    const fit = () => { const el = holder.current; if (el) setH(Math.max(300, Math.round(window.innerHeight - el.getBoundingClientRect().top - 66))); };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { holder, room: h };
}

/** What the corrections laid over the extract changed, in words (1.58). */
function fixWhat(x: NonNullable<AdmData['fix']>, t: ReturnType<typeof useT>, lang: string): string {
  const parts = [
    x.added.length ? t('adm.fix.added', { list: x.added.join(', ') }) : '',
    x.named.length ? t('adm.fix.named', { list: x.named.join(', ') }) : '',
    x.dropped ? t('adm.fix.dropped') : '',
  ].filter(Boolean);
  return parts.length ? parts.join(lang === 'fr' ? ' ; ' : '; ') : t('adm.fix.same');
}
/** The chart cycle after the one the diagram was checked against, once it is in force (charts change at 0901Z): its
 *  first day; '' until then. */
function newerChart(chart: string | undefined, now: number): string {
  const n = chart ? nextChartDay(chart) : '';
  return n && now >= Date.parse(`${n}T09:01:00Z`) ? n : '';
}

/** Diagram block of a runway card: the diagram, the closures listed, legend, source; a large view to zoom and move. */
export function AdmPanel({ v }: { v: AirportView }) {
  const t = useT();
  const f = useFmt();
  const { state, d, reload } = useAdm(v.ap, true);
  const [big, setBig] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const now = Date.now();
  const closures = useMemo(() => admClosures(d && d.ways.length ? d : null, v.movement, now, 24, v.ap?.runways), [d, v.movement, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const inUse = useMemo(() => [...new Set([...v.arr, ...v.dep])], [v.arr.join(), v.dep.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const naming = useMemo(() => (d && d.ways.length && v.ap ? admNaming(d, admProj(v.ap.lat, v.ap.lon)) : null), [d, v.ap]);
  const names = useMemo(() => (d && d.ways.length ? admTaxiways(d) : []), [d]);
  // everything drawn without a name: taxiways and apron taxilanes (1.58)
  const bare = naming ? naming.unnamedM + naming.laneUnnamedM : 0;
  const newer = newerChart(d?.fix?.chart, Date.now());
  const { holder, room } = useRoom([big, names.length]);
  // a taxiway in the list takes the colour of its closure
  const stateOf = (ref: string) => { const st = closures.filter(c => c.kind === 'twy' && c.ref === ref).map(c => c.part === 'unplaced' ? 'restricted' : c.state); return st.includes('now') ? ' now' : st.includes('later') ? ' later' : st.length ? ' restricted' : ''; };
  const open = () => { setFocus(null); setBig(true); };
  const time = (iso: string) => f.time(iso, v.tz);
  if (!v.ap) return null;
  const legend = (
    <div className="adm-legend small">
      <span><i className="sw now" />{t('adm.lg.now')}</span><span><i className="sw later" />{t('adm.lg.later')}</span>
      <span><i className="sw restricted" />{t('adm.lg.restricted')}</span><span><i className="sw inuse" />{t('adm.lg.inuse')}</span>
      <span><i className="sg" />{t('adm.lg.twy')}</span><span><i className="hb" />{t('adm.lg.hold')}</span>
      {closures.some(c => c.part === 'unplaced') && <span><i className="sw unplaced" />{t('adm.lg.unplaced')}</span>}
    </div>
  );
  const km = (m: number) => (m / 1000).toFixed(1).replace('.', f.lang === 'fr' ? ',' : '.');
  return (
    <div className="adm" data-adm={v.icao}>
      <div className="adm-h">
        <span className="eyebrow">{t('adm.title')}</span>
        {d && d.ways.length > 0 && <button className="btn btn-sm btn-quiet" onClick={open} data-adm-big><Icon.expand />{t('adm.enlarge')}</button>}
      </div>
      {state === 'loading' && !d?.ways.length && <p className="small muted">{t('adm.loading')}</p>}
      {state === 'empty' && <p className="small note warn" data-adm-err>{t('adm.none', { e: d?.error ?? '' })} <button className="linkish" onClick={reload}>{t('adm.retry')}</button></p>}
      {d && d.ways.length > 0 && <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={closures} inUse={inUse} bundled={v.ap.runways} onOpen={open} />}
      {d && d.ways.length > 0 && legend}
      {closures.length > 0 ? (
        <ul className="adm-list small" data-adm-list>
          {closures.map((c, i) => <li key={i} className={`st-${c.state}`} title={c.text}><i className={`sw ${c.part === 'unplaced' ? 'unplaced' : c.state}`} />{closureLine(c, t, time)} <span className="muted mono">{c.notam}</span></li>)}
        </ul>
      ) : d && <p className="small muted" data-adm-none>{t('adm.noClosure')}</p>}
      {d && <p className="small muted adm-src">{t('adm.src', { d: d.fetchedAt.slice(0, 10) })}{d.error ? ` · ${t('adm.stale')}` : ''}</p>}
      {big && d && (
        <Drawer title={`${v.icao} — ${t('adm.title')}`} onClose={() => setBig(false)} wide full>
          {names.length > 0 && (
            <div className="adm-find" data-adm-find>
              <span className="eyebrow" title={t('adm.find')}>{t('adm.twys')} <b>{names.length}</b></span>
              <div className="adm-chips">
                {names.map(r => <button key={r} className={`adm-chip${focus === r ? ' on' : ''}${stateOf(r)}`} onClick={() => setFocus(x => (x === r ? null : r))} aria-pressed={focus === r} title={`${t('adm.find')} — TWY ${r}`} data-adm-chip={r}>{r}</button>)}
                {bare >= 100 && <button className={`adm-chip none${focus === '' ? ' on' : ''}`} onClick={() => setFocus(x => (x === '' ? null : ''))} aria-pressed={focus === ''} data-adm-chip="">{t('adm.noName', { km: km(bare) })}</button>}
              </div>
            </div>
          )}
          <div ref={holder}>
            <AdmSvg d={d} lat0={v.ap.lat} lon0={v.ap.lon} closures={closures} inUse={inUse} bundled={v.ap.runways} zoomable height={room} focus={focus} />
          </div>
          {legend}
          <p className="small muted adm-hint">{t('adm.zoomHint')}</p>
          {closures.length > 0 && <ul className="adm-list small">{closures.map((c, i) => <li key={i} className={`st-${c.state}`}><i className={`sw ${c.part === 'unplaced' ? 'unplaced' : c.state}`} />{closureLine(c, t, time)} <span className="muted mono">{c.notam}</span><br /><span className="muted mono adm-ntext">{c.text}</span></li>)}</ul>}
          <p className="small muted adm-src" data-adm-naming>
            {t('adm.src', { d: d.fetchedAt.slice(0, 10) })}{d.error ? ` · ${t('adm.stale')}` : ''}
            {naming && names.length > 0 ? ` ${t(bare >= 100 ? 'adm.named.some' : 'adm.named.all', { n: names.length, km: km(naming.unnamedM), lkm: km(naming.laneUnnamedM) })}` : ''}
            {' '}<span data-adm-fix={d.fix ? 'yes' : d.fixError ? 'failed' : 'no'}>{d.fix ? t('adm.fix', { d: d.fix.asof, c: d.fix.chart ?? '—', what: fixWhat(d.fix, t, f.lang) }) : t(d.fixError ? 'adm.fix.failed' : 'adm.unchecked')}{d.fix && newer ? ` ${t('adm.fix.older', { d: newer })}` : ''}</span>
            {d.v == null ? ` ${t('adm.oldCopy')}` : ''}
            {' '}<button className="linkish" onClick={reload} disabled={state === 'loading'} data-adm-refresh>{state === 'loading' ? t('adm.refreshing') : t('adm.refresh')}</button>
          </p>
        </Drawer>
      )}
    </div>
  );
}
