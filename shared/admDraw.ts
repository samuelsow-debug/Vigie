// Airport diagram, drawing side (1.57): the flat projection, the frame, and where the names go — every named taxiway
// gets its sign, long taxiways get it again along the way, no two names overlap. Pure geometry, shared by the
// diagram (SVG) and the map layer (Leaflet).
import { ADM_WIDTH, refsOf, type AdmData, type AdmRunway, type AdmWay } from './aerodrome';

const M_LAT = 110_540;
type Pt = [number, number];

/** Metres east (x) and south (y, as on a screen) of the airport reference point. */
export interface AdmProj { lat0: number; lon0: number; x: (lon: number) => number; y: (lat: number) => number; lon: (x: number) => number; lat: (y: number) => number }
export function admProj(lat0: number, lon0: number): AdmProj {
  const k = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  return { lat0, lon0, x: lon => (lon - lon0) * k, y: lat => -(lat - lat0) * M_LAT, lon: x => lon0 + x / k, lat: y => lat0 - y / M_LAT };
}
const ptsOf = (w: AdmWay, p: AdmProj): Pt[] => { const o: Pt[] = []; for (let i = 0; i + 1 < w.c.length; i += 2) o.push([p.x(w.c[i]), p.y(w.c[i + 1])]); return o; };

/** Frame [x, y, width, height] around everything drawn except the boundary, with a small margin. */
export function admBox(d: AdmData, p: AdmProj): [number, number, number, number] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const w of d.ways) {
    if (w.k === 'bound') continue;
    for (let i = 0; i + 1 < w.c.length; i += 2) { const X = p.x(w.c[i]), Y = p.y(w.c[i + 1]); x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  }
  if (!Number.isFinite(x0)) { x0 = -2000; x1 = 2000; y0 = -2000; y1 = 2000; }
  const pad = 40;
  return [x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad];
}

// ---------------------------------------------------------------- names

/** twy / tl: taxiway and taxilane signs · rwy: runway end · area: apron, terminal, building · lane: named taxilane · stand, gate */
export type AdmLabelKind = 'rwy' | 'twy' | 'tl' | 'area' | 'lane' | 'stand' | 'gate';
/**
 * A name on the diagram: centre in metres (projection), size in screen pixels; ax, ay: the point of the taxiway it
 * names when the sign had to be set beside it (a leader line joins the two).
 */
export interface AdmLabel { kind: AdmLabelKind; text: string; x: number; y: number; w: number; h: number; ax?: number; ay?: number }
/** Character width, padding, height and font size (px) of each kind of name. */
export const ADM_TEXT = {
  rwy: { cw: 7.4, pad: 9, h: 17, font: 12 },
  twy: { cw: 6.5, pad: 7, h: 14, font: 10.5 },
  name: { cw: 5.7, pad: 4, h: 12, font: 10 },
  stand: { cw: 5.3, pad: 2, h: 11, font: 9 },
} as const;
/** On the map, where an airport is a few centimetres wide: plain small names instead of signs. */
const ADM_TEXT_SMALL = { cw: 6.2, pad: 3, h: 12 } as const;
const sizeOf = (kind: AdmLabelKind, text: string, small = false) => {
  const m = small && kind !== 'stand' && kind !== 'gate' ? ADM_TEXT_SMALL : kind === 'rwy' ? ADM_TEXT.rwy : kind === 'twy' || kind === 'tl' ? ADM_TEXT.twy : kind === 'area' || kind === 'lane' ? ADM_TEXT.name : ADM_TEXT.stand;
  return { w: Math.round(text.length * m.cw + m.pad), h: m.h };
};
/** Stand and gate numbers appear from this scale (metres per pixel). */
export const ADM_STAND_SCALE = 1.5;

interface Stretch { pts: Pt[]; len: number }
interface Named { ref: string; len: number; stretches: Stretch[]; /** a taxilane that carries on from the taxiway of the same name */ joined?: boolean }
interface Prep {
  twy: Named[]; tl: Named[];
  /** apron: one known by a designator only ("5"), named "Apron 5" when drawn */
  areas: Array<{ text: string; apron?: boolean; at: Pt[]; w: number; h: number }>;
  lanes: Array<{ text: string; at: Pt; len: number }>;
  stands: Array<{ text: string; at: Pt }>; gates: Array<{ text: string; at: Pt }>;
  rwys: Array<{ a: Pt; b: Pt; half: number; name: string }>;
  /** every piece of taxiway and taxilane centreline, to keep a sign set beside its own taxiway off the others */
  segs: Array<{ a: Pt; b: Pt; k: 'twy' | 'tl'; refs: string[] }>;
}

const lenOf = (p: Pt[]) => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return s; };
/** The point at distance s along a polyline. */
function along(p: Pt[], s: number): Pt {
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const seg = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (acc + seg >= s) { const f = seg ? (s - acc) / seg : 0; return [p[i - 1][0] + f * (p[i][0] - p[i - 1][0]), p[i - 1][1] + f * (p[i][1] - p[i - 1][1])]; }
    acc += seg;
  }
  return p[p.length - 1];
}
const segDist = (x: number, y: number, a: Pt, b: Pt) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0; return Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)); };

/**
 * One taxiway cut into stretches between its junctions with other taxiways and runways: a name set in the middle
 * of a stretch stays clear of the intersections, where the names of the others are wanted.
 */
function stretches(ways: Array<{ keys: string[]; pts: Pt[] }>, junction: (k: string) => boolean): Stretch[] {
  const adj = new Map<string, string[]>(), at = new Map<string, Pt>();
  for (const w of ways) for (let i = 0; i < w.pts.length; i++) {
    at.set(w.keys[i], w.pts[i]);
    if (!adj.has(w.keys[i])) adj.set(w.keys[i], []);
    if (i && w.keys[i] !== w.keys[i - 1]) { adj.get(w.keys[i])!.push(w.keys[i - 1]); adj.get(w.keys[i - 1])!.push(w.keys[i]); }
  }
  const through = (k: string) => adj.get(k)!.length === 2 && !junction(k);
  const used = new Set<string>(), id = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const out: Stretch[] = [];
  const walk = (from: string, to: string) => {
    const line = [at.get(from)!];
    for (let prev = from, cur = to; ;) {
      used.add(id(prev, cur)); line.push(at.get(cur)!);
      if (!through(cur)) break;
      const next = adj.get(cur)!.find(n => n !== prev);
      if (next == null || used.has(id(cur, next))) break;
      prev = cur; cur = next;
    }
    out.push({ pts: line, len: lenOf(line) });
  };
  for (const [k, ns] of adj) if (!through(k)) for (const n of ns) if (!used.has(id(k, n))) walk(k, n);
  for (const [k, ns] of adj) for (const n of ns) if (!used.has(id(k, n))) walk(k, n); // loops with no junction
  return out.filter(s => s.len > 0);
}

/** Where the name of a polygon can go: points inside it, the farthest from its outline first (the middle one on a tie). */
function inside(c: Pt[]): { at: Pt[]; w: number; h: number } {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of c) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const hit = (x: number, y: number) => { let on = false; for (let i = 0, j = c.length - 1; i < c.length; j = i++) if (c[i][1] > y !== c[j][1] > y && x < ((c[j][0] - c[i][0]) * (y - c[i][1])) / (c[j][1] - c[i][1]) + c[i][0]) on = !on; return on; };
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, found: Array<{ p: Pt; d: number; m: number }> = [];
  for (let i = 1; i < 10; i++) for (let j = 1; j < 10; j++) {
    const x = x0 + ((x1 - x0) * i) / 10, y = y0 + ((y1 - y0) * j) / 10;
    if (!hit(x, y)) continue;
    let dm = Infinity;
    for (let n = 1; n < c.length; n++) dm = Math.min(dm, segDist(x, y, c[n - 1], c[n]));
    found.push({ p: [x, y], d: Math.round(dm), m: Math.hypot(x - mx, y - my) });
  }
  found.sort((a, b) => b.d - a.d || a.m - b.m);
  return { at: found.length ? found.slice(0, 4).map(f => f.p) : [[mx, my]], w: x1 - x0, h: y1 - y0 };
}

const prepared = new WeakMap<AdmData, { p: AdmProj; rws: AdmRunway[]; prep: Prep }>();
function prepare(d: AdmData, p: AdmProj, rws: AdmRunway[]): Prep {
  const hit = prepared.get(d);
  if (hit && hit.p === p && hit.rws === rws) return hit.prep;
  // who uses each point: a point of a taxiway also used by a runway or by another taxiway is a junction
  const users = new Map<string, Set<number>>();
  const lines = d.ways.map((w, i) => ({ w, i })).filter(x => (x.w.k === 'rwy' || x.w.k === 'twy' || x.w.k === 'tl') && !x.w.area && x.w.c.length >= 4)
    .map(x => ({ ...x, pts: ptsOf(x.w, p), keys: Array.from({ length: x.w.c.length / 2 }, (_, n) => `${x.w.c[2 * n]},${x.w.c[2 * n + 1]}`), refs: refsOf(x.w) }));
  for (const l of lines) for (const k of l.keys) (users.get(k) ?? users.set(k, new Set()).get(k)!).add(l.i);
  const refsAt = new Map(lines.map(l => [l.i, l] as const));
  const named = (kind: 'twy' | 'tl'): Named[] => {
    const by = new Map<string, typeof lines>();
    for (const l of lines) if (l.w.k === kind) for (const r of l.refs) (by.get(r) ?? by.set(r, []).get(r)!).push(l);
    return [...by].map(([ref, ws]) => {
      const mine = new Set(ws.map(w => w.i));
      const junction = (k: string) => [...(users.get(k) ?? [])].some(i => !mine.has(i) && !(refsAt.get(i)!.w.k === kind && refsAt.get(i)!.refs.includes(ref)));
      const st = stretches(ws, junction).sort((a, b) => b.len - a.len);
      const joined = kind === 'tl' && ws.some(w => w.keys.some(k => [...(users.get(k) ?? [])].some(i => refsAt.get(i)!.w.k === 'twy' && refsAt.get(i)!.refs.includes(ref))));
      return { ref, len: st.reduce((s, x) => s + x.len, 0), stretches: st, ...(joined ? { joined } : {}) };
    }).sort((a, b) => a.len - b.len || a.ref.localeCompare(b.ref));
  };
  const areas: Prep['areas'] = [];
  for (const w of d.ways) {
    if (!w.area || !(w.k === 'term' || w.k === 'bldg' || w.k === 'apron')) continue;
    const text = (w.name ?? (w.k === 'apron' ? w.ref : '')).trim();
    if (!text || text.length > 46) continue;
    const g = inside(ptsOf(w, p));
    areas.push({ text, ...(w.k === 'apron' && !w.name && text.length <= 3 ? { apron: true } : {}), ...g });
  }
  areas.sort((a, b) => b.w * b.h - a.w * a.h);
  const lanes: Prep['lanes'] = [];
  for (const l of lines) {
    if (l.w.k !== 'tl' || !l.w.name) continue;
    const len = lenOf(l.pts), cur = lanes.find(x => x.text === l.w.name);
    if (!cur) lanes.push({ text: l.w.name, at: along(l.pts, len / 2), len });
    else if (len > cur.len) { cur.at = along(l.pts, len / 2); cur.len = len; }
  }
  // stand numbers: the stand itself (a point) rather than its lead-in line; a gate number only where no stand carries it
  const numbered = (f: (w: AdmWay) => boolean) => d.ways.filter(w => w.ref && f(w)).map(w => { const q = ptsOf(w, p); return { text: w.ref, at: q.length === 1 ? q[0] : along(q, lenOf(q) / 2) }; });
  const far = (x: { text: string; at: Pt }, list: Array<{ text: string; at: Pt }>, m: number) => !list.some(y => y.text === x.text && Math.hypot(y.at[0] - x.at[0], y.at[1] - x.at[1]) < m);
  const stands = numbered(w => w.k === 'stand' && w.c.length === 2);
  for (const x of numbered(w => w.k === 'stand' && w.c.length > 2)) if (far(x, stands, 150)) stands.push(x);
  const gates = numbered(w => w.k === 'gate').filter(x => far(x, stands, 200));
  const rwys = rws.map(r => ({ a: [p.x(r.ends[0][0]), p.y(r.ends[0][1])] as Pt, b: [p.x(r.ends[1][0]), p.y(r.ends[1][1])] as Pt, half: Math.max(...r.ways.map(i => d.ways[i]?.w ?? ADM_WIDTH.rwy)) / 2, name: r.name }));
  const segs: Prep['segs'] = [];
  for (const l of lines) if (l.w.k !== 'rwy') for (let i = 1; i < l.pts.length; i++) segs.push({ a: l.pts[i - 1], b: l.pts[i], k: l.w.k as 'twy' | 'tl', refs: l.refs });
  const prep: Prep = { twy: named('twy'), tl: named('tl'), areas, lanes, stands, gates, rwys, segs };
  prepared.set(d, { p, rws, prep });
  return prep;
}

/** Runway end designators just beyond the two ends of each runway as drawn (the "06" end is the south-west one). */
function runwayEnds(prep: Prep, u: number, small: boolean): Array<AdmLabel & { dx: number; dy: number }> {
  const out: Array<AdmLabel & { dx: number; dy: number }> = [];
  for (const r of prep.rwys) {
    const ends = r.name.split(/[;/]/).map(s => s.trim()).filter(Boolean);
    const n = Number.parseInt(ends[0] ?? '', 10);
    if (!Number.isFinite(n)) continue;
    const th = (n * 10 * Math.PI) / 180, hx = Math.sin(th), hy = -Math.cos(th);
    const [lo, hi] = r.a[0] * hx + r.a[1] * hy <= r.b[0] * hx + r.b[1] * hy ? [r.a, r.b] : [r.b, r.a];
    const L = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) || 1, ax = (hi[0] - lo[0]) / L, ay = (hi[1] - lo[1]) / L;
    ends.slice(0, 2).forEach((text, i) => {
      const s = sizeOf('rwy', text, small), off = (Math.abs(ax) * s.w + Math.abs(ay) * s.h) / 2 * u + 5 * u, e = i ? hi : lo, sg = i ? 1 : -1;
      out.push({ kind: 'rwy', text, x: e[0] + sg * ax * off, y: e[1] + sg * ay * off, ...s, dx: sg * ax, dy: sg * ay });
    });
  }
  return out;
}

/**
 * The names to draw at a scale of u metres per pixel, none overlapping another: runway ends first, then one sign
 * for every named taxiway (the shortest first: they have the fewest places to go), taxilanes, then the signs again
 * along the long taxiways (every `repeat` pixels), stand and gate numbers when close enough, and the names of
 * terminals and aprons where they fit. The same taxiway keeps its first sign at the same spot as the scale changes.
 * opt.small: the sizes of plain small names (the map layer from afar); opt.ends: false leaves the runway ends out;
 * opt.leaders: false keeps every sign on or right beside its taxiway (the map layer draws no leader lines);
 * opt.apron: the word put before an apron known by its designator only ("Apron 5").
 */
export function admLabels(d: AdmData, p: AdmProj, u: number, rws: AdmRunway[], opt: { repeat?: number; small?: boolean; ends?: boolean; leaders?: boolean; apron?: string } = {}): AdmLabel[] {
  const prep = prepare(d, p, rws), repeat = opt.repeat ?? 230, small = !!opt.small, leaders = opt.leaders ?? !small;
  const out: AdmLabel[] = [], PAD = 2, CELL = 80;
  const grid = new Map<string, AdmLabel[]>(), byText = new Map<string, AdmLabel[]>();
  const cellsOf = (x: number, y: number, w: number, h: number) => {
    const o: string[] = [];
    for (let i = Math.floor((x / u - w / 2 - PAD) / CELL); i <= Math.floor((x / u + w / 2 + PAD) / CELL); i++)
      for (let j = Math.floor((y / u - h / 2 - PAD) / CELL); j <= Math.floor((y / u + h / 2 + PAD) / CELL); j++) o.push(`${i},${j}`);
    return o;
  };
  const free = (x: number, y: number, w: number, h: number) => {
    for (const c of cellsOf(x, y, w, h)) for (const l of grid.get(c) ?? [])
      if (Math.abs(l.x - x) / u < (l.w + w) / 2 + PAD && Math.abs(l.y - y) / u < (l.h + h) / 2 + PAD) return false;
    return true;
  };
  const put = (l: AdmLabel) => {
    out.push(l);
    for (const c of cellsOf(l.x, l.y, l.w, l.h)) (grid.get(c) ?? grid.set(c, []).get(c)!).push(l);
    (byText.get(l.text) ?? byText.set(l.text, []).get(l.text)!).push(l);
  };
  const twin = (text: string, x: number, y: number, px: number) => (byText.get(text) ?? []).some(l => Math.hypot(l.x - x, l.y - y) / u < px);
  const onRunway = (x: number, y: number, h: number) => prep.rwys.some(r => segDist(x, y, r.a, r.b) < r.half + (h / 2) * u);
  const tryPut = (kind: AdmLabelKind, text: string, at: Pt, same = 0, anchor?: Pt): boolean => {
    const s = sizeOf(kind, text, small);
    if ((kind === 'twy' || kind === 'tl') && onRunway(at[0], at[1], s.h)) return false;
    if (!free(at[0], at[1], s.w, s.h) || (same && twin(text, at[0], at[1], same))) return false;
    put({ kind, text, x: at[0], y: at[1], ...s, ...(anchor ? { ax: anchor[0], ay: anchor[1] } : {}) });
    return true;
  };
  // runway ends: just beyond the end; where two runways end side by side, the second a little further out, or to one side
  if (opt.ends !== false) for (const { dx, dy, ...l } of runwayEnds(prep, u, small)) {
    const spots: Pt[] = [...[0, 10, 20, 32].map(k => [l.x + dx * k * u, l.y + dy * k * u] as Pt), ...[1, -1].map(sd => [l.x - dy * sd * (l.h + 3) * u, l.y + dx * sd * (l.h + 3) * u] as Pt)];
    const at = spots.find(q => free(q[0], q[1], l.w, l.h)) ?? spots[0];
    put({ ...l, x: at[0], y: at[1] });
  }
  // one sign per taxiway: the middle of a stretch between two junctions (the longest first), else off the middle
  const FRACTIONS = [0.5, 0.36, 0.64, 0.24, 0.76];
  // no room on a short taxiway itself: just beside the middle of it, else a little further out at the end of a
  // leader line, round the compass — always clear of the centrelines of the other taxiways
  const beside = (kind: 'twy' | 'tl', t: Named): boolean => {
    const z = sizeOf(kind, t.ref, small), reach = (Math.min(z.w, z.h) / 2 + 2) * u;
    const clear = (at: Pt) => !prep.segs.some(g => !(g.k === kind && g.refs.includes(t.ref))
      && at[0] > Math.min(g.a[0], g.b[0]) - reach && at[0] < Math.max(g.a[0], g.b[0]) + reach && at[1] > Math.min(g.a[1], g.b[1]) - reach && at[1] < Math.max(g.a[1], g.b[1]) + reach
      && segDist(at[0], at[1], g.a, g.b) < reach);
    for (const s of t.stretches.slice(0, 4)) {
      const m = along(s.pts, s.len / 2), a = along(s.pts, Math.max(0, s.len / 2 - 1)), b = along(s.pts, Math.min(s.len, s.len / 2 + 1));
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!L) continue;
      const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L, step = ((Math.abs(nx) * z.w + Math.abs(ny) * z.h) / 2 + 4) * u;
      for (const side of [1, -1]) {
        const at: Pt = [m[0] + nx * side * step, m[1] + ny * side * step];
        if (clear(at) && tryPut(kind, t.ref, at, 0, m)) return true;
      }
    }
    if (!leaders) return false; // the map layer draws no leader lines
    for (const r of [26, 38, 52, 68]) for (const s of t.stretches.slice(0, 2)) {
      const m = along(s.pts, s.len / 2);
      for (let i = 0; i < 12; i++) {
        const at: Pt = [m[0] + Math.cos((i * Math.PI) / 6) * r * u, m[1] + Math.sin((i * Math.PI) / 6) * r * u];
        if (clear(at) && tryPut(kind, t.ref, at, 0, m)) return true;
      }
    }
    return false;
  };
  const first = (kind: 'twy' | 'tl', list: Named[]) => {
    for (const t of list) {
      let done = false;
      // a taxilane that carries on from the taxiway of the same name is signed like one more stretch of it (below)
      if (t.joined || (kind === 'tl' && t.stretches.some(s => twin(t.ref, ...along(s.pts, s.len / 2), 140)))) continue;
      for (const f of FRACTIONS) { for (const s of t.stretches) { if (tryPut(kind, t.ref, along(s.pts, s.len * f))) { done = true; break; } } if (done) break; }
      if (!done) beside(kind, t);
    }
  };
  first('twy', prep.twy);
  first('tl', prep.tl);
  const again = (kind: 'twy' | 'tl', list: Named[]) => {
    for (const t of list) for (const s of t.stretches) {
      const n = Math.floor(s.len / u / repeat);
      for (let i = 0; i < n; i++) tryPut(kind, t.ref, along(s.pts, (s.len * (i + 0.5)) / n), repeat * 0.7);
      if (!n && s.len / u > 60) tryPut(kind, t.ref, along(s.pts, s.len / 2), repeat * 0.7);
    }
  };
  again('twy', [...prep.twy].reverse());
  again('tl', [...prep.tl].reverse());
  // close up, the stand and gate numbers come before the names of the places they stand on
  if (u <= ADM_STAND_SCALE) {
    for (const s of prep.stands) tryPut('stand', s.text, s.at, 30);
    for (const g of prep.gates) tryPut('gate', g.text, g.at, 60);
  }
  for (const a of prep.areas) {
    const text = a.apron ? `${opt.apron ?? 'Apron'} ${a.text}` : a.text, s = sizeOf('area', text, small);
    if (a.w / u >= s.w * 0.8 && a.h / u >= s.h * 1.2) a.at.some(q => tryPut('area', text, q, 400));
  }
  for (const l of prep.lanes) if (l.len / u >= sizeOf('lane', l.text, small).w * 0.8) tryPut('lane', l.text, l.at, 400);
  return out;
}

/** How the named taxiways fare at a scale: how many have a sign, and the ones that found no room. */
export function admCoverage(d: AdmData, p: AdmProj, u: number, rws: AdmRunway[]): { named: number; shown: number; missing: string[] } {
  const prep = prepare(d, p, rws), shown = new Set(admLabels(d, p, u, rws).filter(l => l.kind === 'twy').map(l => l.text));
  return { named: prep.twy.length, shown: prep.twy.filter(t => shown.has(t.ref)).length, missing: prep.twy.filter(t => !shown.has(t.ref)).map(t => t.ref) };
}

/**
 * Naming in the source: how many taxiway names there are, the length of taxiway drawn without one, and (1.58) the
 * same for the taxilanes of the aprons, which often carry none: a lane called by a name ("North Ramp") counts as named.
 */
export function admNaming(d: AdmData, p: AdmProj): { named: number; unnamedM: number; totalM: number; laneUnnamedM: number; laneTotalM: number } {
  let un = 0, all = 0, lun = 0, lall = 0;
  const refs = new Set<string>();
  for (const w of d.ways) {
    if ((w.k !== 'twy' && w.k !== 'tl') || w.area || w.c.length < 4) continue;
    const len = lenOf(ptsOf(w, p));
    if (w.k === 'twy') { all += len; if (w.ref) for (const r of refsOf(w)) refs.add(r); else un += len; }
    else { lall += len; if (!w.ref && !w.name) lun += len; }
  }
  return { named: refs.size, unnamedM: Math.round(un), totalM: Math.round(all), laneUnnamedM: Math.round(lun), laneTotalM: Math.round(lall) };
}

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
/** The names of the taxiways of the diagram, then those carried by taxilanes only, each in natural order (A, A1, A2, A10, B …). */
export function admTaxiways(d: AdmData): string[] {
  const twy = new Set<string>(), tl = new Set<string>();
  for (const w of d.ways) if ((w.k === 'twy' || w.k === 'tl') && !w.area) for (const r of refsOf(w)) (w.k === 'twy' ? twy : tl).add(r);
  return [...[...twy].sort(natural), ...[...tl].filter(r => !twy.has(r)).sort(natural)];
}
/** The ways of one taxiway (taxilanes of the same name included), or with ref '' everything mapped without a name:
 *  taxiways without a designator and taxilanes with neither designator nor name. */
export const admWaysOf = (d: AdmData, ref: string): AdmWay[] => d.ways.filter(w => !w.area && w.c.length >= 4 && (ref ? (w.k === 'twy' || w.k === 'tl') && refsOf(w).includes(ref) : (w.k === 'twy' && !w.ref) || (w.k === 'tl' && !w.ref && !w.name)));
/** Frame [x, y, width, height] around one taxiway, or null if the diagram has none of that name. */
export function admExtent(d: AdmData, p: AdmProj, ref: string): [number, number, number, number] | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const w of admWaysOf(d, ref)) for (let i = 0; i + 1 < w.c.length; i += 2) { const X = p.x(w.c[i]), Y = p.y(w.c[i + 1]); x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : null;
}
