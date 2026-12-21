// Airport diagrams (1.43, redrawn in 1.57): runways, taxiways, taxilanes, aprons, buildings, stands and holding
// positions from OpenStreetMap (ODbL), with the runway and taxiway closures of the NOTAMs laid on them — whole
// runways or taxiways, or the part of a taxiway between two others ("TWY A BTN TWY B AND TWY C CLSD"), or on one
// side of another ("TWY A W OF TWY B CLSD").
import { isActiveAt, runwayClosures } from './notam';
import type { Notam } from './types';

/**
 * rwy runway · twy taxiway · tl taxilane · apron · term terminal · bldg hangar, tower or other airport building ·
 * pave pavement mapped as an area · stop stopway · heli helipad · hold holding position (a bar across the taxiway) ·
 * stand parking position · gate · twr control tower (point) · bound aerodrome boundary.
 */
export type AdmKind = 'rwy' | 'twy' | 'tl' | 'apron' | 'term' | 'bldg' | 'pave' | 'stop' | 'heli' | 'hold' | 'stand' | 'gate' | 'twr' | 'bound';
/**
 * One feature: coordinates flattened [lon, lat, lon, lat, …]; a single pair is a point (stand, gate, tower);
 * area = closed polygon, h = its holes; w = width in metres when OpenStreetMap gives one;
 * t (holding position) = 'r' before a runway, 'i' intermediate; x = laid over the source by a correction (1.58):
 * 'a' a stretch added, 'n' a name set.
 */
export interface AdmWay { k: AdmKind; ref: string; name?: string; area?: boolean; w?: number; c: number[]; h?: number[][]; t?: 'r' | 'i'; x?: 'a' | 'n' }
/** What the corrections laid over an extract changed (1.58, shared/admFix.ts): taxiways added, names set, and the
 *  number of places where pavement that no longer exists was removed. */
export interface AdmFixed { asof: string; chart?: string; added: string[]; named: string[]; dropped: number }
/** v: 2 from 1.57 (all the kinds above); absent in the copies made before, which hold rwy, twy, tl, apron and term only. */
export interface AdmData {
  v?: number; icao: string; fetchedAt: string; source: string; ways: AdmWay[]; error?: string;
  /** the corrections laid over the extract (1.58): what they changed */
  fix?: AdmFixed;
  /** set in the browser when the corrections could not be asked for: the extract is then shown as it is, and says so */
  fixError?: boolean;
}
/** Validate snapshots before replacing another copy, including data read back from browser storage. */
export function validAdm(d: AdmData | undefined | null, icao: string): boolean {
  const coords = (c: number[]) => Array.isArray(c) && c.length >= 2 && c.length % 2 === 0 &&
    c.every((x, i) => Number.isFinite(x) && Math.abs(x) <= (i % 2 ? 90 : 180));
  return d?.icao === icao && Number.isFinite(Date.parse(d.fetchedAt)) && Date.parse(d.fetchedAt) <= Date.now() + 300_000 &&
    Array.isArray(d.ways) && d.ways.every(w => w && coords(w.c) && (!w.h || (Array.isArray(w.h) && w.h.every(coords)))) &&
    d.ways.some(w => (w.k === 'rwy' || w.k === 'twy') && w.c.length >= 4);
}
// North America, including Canada. Keep interactive requests and snapshots on the same service.
export const ADM_OVERPASS = 'https://ovp.dresel.systems/api-na/interpreter';
export const ADM_AGENT = 'Vigie (https://vigieaero.ca; airport diagrams)';
export const ADM_V = 2;
export const ADM_SOURCE = '© OpenStreetMap contributors (ODbL), via the Overpass API';
/** Pavement widths (m) drawn where OpenStreetMap gives none. */
export const ADM_WIDTH = { rwy: 45, twy: 23, tl: 15 } as const;

// ---------------------------------------------------------------- Overpass query and compaction (server)

/** Everything tagged as part of an aerodrome within r metres of the reference point. */
export const overpassQuery = (lat: number, lon: number, r: number) => {
  const a = `(around:${Math.round(r)},${lat.toFixed(5)},${lon.toFixed(5)})`;
  return `[out:json][timeout:25];(nwr["aeroway"]${a};way["area:aeroway"]${a};);out body geom;`;
};

type Geo = Array<{ lat: number; lon: number } | null>;
interface OsmEl {
  type: 'node' | 'way' | 'relation'; id: number; tags?: Record<string, string>;
  lat?: number; lon?: number; nodes?: number[]; geometry?: Geo;
  members?: Array<{ type: string; ref?: number; role?: string; geometry?: Geo }>;
}
const M_LAT = 110_540;
const mLon = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

/** Douglas–Peucker on a polyline, never dropping the points in `keep` (junctions with other ways). */
function simplify(pts: Array<[number, number]>, keep: boolean[], tolM: number): Array<[number, number]> {
  if (pts.length < 3) return pts;
  const k = mLon(pts[0][1]);
  const out = new Array(pts.length).fill(false);
  out[0] = out[pts.length - 1] = true;
  keep.forEach((x, i) => { if (x) out[i] = true; });
  const stack: Array<[number, number]> = [];
  // split at kept points, simplify each stretch
  let a = 0;
  for (let i = 1; i < pts.length; i++) if (out[i]) { stack.push([a, i]); a = i; }
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    if (i1 - i0 < 2) continue;
    const [x0, y0] = [pts[i0][0] * k, pts[i0][1] * M_LAT], [x1, y1] = [pts[i1][0] * k, pts[i1][1] * M_LAT];
    let dMax = -1, iMax = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const [x, y] = [pts[i][0] * k, pts[i][1] * M_LAT];
      const dx = x1 - x0, dy = y1 - y0, L = dx * dx + dy * dy;
      const tt = L ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / L)) : 0;
      const d = Math.hypot(x - (x0 + tt * dx), y - (y0 + tt * dy));
      if (d > dMax) { dMax = d; iMax = i; }
    }
    if (dMax > tolM) { out[iMax] = true; stack.push([i0, iMax], [iMax, i1]); }
  }
  return pts.filter((_, i) => out[i]);
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const flat = (pts: Array<[number, number]>) => pts.flatMap(([x, y]) => [r6(x), r6(y)]);
const geo = (g?: Geo) => (g ?? []).filter((p): p is { lat: number; lon: number } => !!p).map(p => [p.lon, p.lat] as [number, number]);
const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
const isRing = (p: Array<[number, number]>) => p.length >= 4 && same(p[0], p[p.length - 1]);
/** A ring simplified as a whole: the closing point stays, a ring never shrinks under a triangle. */
const ring = (p: Array<[number, number]>, tolM: number) => { const s = simplify(p, [], tolM); return s.length >= 4 ? s : p; };

/** Open ways of a multipolygon joined end to end into closed rings; a chain left open is closed as it is. */
function joinRings(parts: Array<Array<[number, number]>>): Array<Array<[number, number]>> {
  const left = parts.filter(p => p.length >= 2).map(p => [...p]);
  const out: Array<Array<[number, number]>> = [];
  while (left.length) {
    const cur = left.shift()!;
    for (let grew = true; grew && !isRing(cur);) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const q = left[i], end = cur[cur.length - 1];
        if (same(q[0], end)) cur.push(...q.slice(1));
        else if (same(q[q.length - 1], end)) cur.push(...[...q].reverse().slice(1));
        else continue;
        left.splice(i, 1); grew = true; break;
      }
    }
    if (!isRing(cur)) cur.push(cur[0]);
    if (cur.length >= 4) out.push(cur);
  }
  return out;
}
/** Is the point inside the ring (flat lon,lat pairs)? */
export function inRing(x: number, y: number, c: number[]): boolean {
  let inside = false;
  for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [c[i], c[i + 1], c[j], c[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** Distance (m) from a point to the outline of a ring. */
function ringDist(x: number, y: number, c: number[]): number {
  const k = mLon(y);
  let d = Infinity;
  for (let i = 0; i + 3 < c.length; i += 2) {
    const [ax, ay, bx, by] = [(c[i] - x) * k, (c[i + 1] - y) * M_LAT, (c[i + 2] - x) * k, (c[i + 3] - y) * M_LAT];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    d = Math.min(d, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return d;
}

/** A designator written as a name ("Q", "Taxiway B6L") is the taxiway's reference; other names are kept as names. */
const DESIGNATOR = /^(?:(?:twy|taxiway|taxilane)\s+)?([a-z]{1,2}(?:\d{1,2}[a-z]?)?)$/i;
function naming(t: Record<string, string>, k: AdmKind): { ref: string; name?: string } {
  let ref = (t.ref ?? '').trim(), name = (t.name ?? '').trim();
  if (k === 'twy' || k === 'tl') {
    const m = DESIGNATOR.exec(name);
    if (m && (!ref || ref.toUpperCase() === m[1].toUpperCase())) { ref ||= m[1].toUpperCase(); name = ''; }
  } else if (k === 'stand' || k === 'gate') { ref ||= name; name = ''; }
  else if (name === ref) name = '';
  return { ref, ...(name ? { name: name.slice(0, 60) } : {}) };
}
/** What a way is, from its tags; closed = its first and last points are the same. */
function wayKind(t: Record<string, string>, closed: boolean): { k: AdmKind; area: boolean } | null {
  const a = t.aeroway, aa = t['area:aeroway'];
  if (a === 'runway') return { k: 'rwy', area: t.area === 'yes' };
  if (a === 'taxiway') return closed && t.area === 'yes' ? { k: 'pave', area: true } : { k: 'twy', area: false };
  if (a === 'taxilane') return { k: 'tl', area: false };
  if (a === 'apron') return { k: 'apron', area: true };
  if (a === 'terminal') return { k: 'term', area: true };
  if (a === 'hangar' || a === 'tower' || a === 'control_tower' || a === 'control_center') return closed ? { k: 'bldg', area: true } : null;
  if (a === 'helipad') return closed ? { k: 'heli', area: true } : null;
  if (a === 'stopway') return { k: 'stop', area: closed };
  if (a === 'holding_position') return { k: 'hold', area: false };
  if (a === 'parking_position') return { k: 'stand', area: false };
  if (a === 'aerodrome') return closed ? { k: 'bound', area: true } : null;
  if (!a && aa) return aa === 'runway' ? { k: 'rwy', area: true } : closed ? { k: 'pave', area: true } : null;
  return null;
}
const holdType = (t: Record<string, string>): { t?: 'r' | 'i' } => {
  const x = (t['holding_position:type'] ?? '').toLowerCase();
  return x === 'runway' || x === 'ils' ? { t: 'r' } : x === 'intermediate' ? { t: 'i' } : {};
};
/** Kinds dropped when they lie well outside the boundary of the aerodrome (a helipad or an apron of a neighbour). */
const OUTSIDE = new Set<AdmKind>(['apron', 'term', 'bldg', 'pave', 'heli', 'stand', 'gate', 'twr']);

/**
 * Overpass JSON → compact diagram. Nodes shared by two ways are kept exactly, so junctions stay findable.
 * centre: [lon, lat] of the airport, to tell its boundary from a neighbour's when the ICAO code is not tagged.
 */
export function compactOverpass(j: unknown, icao: string, fetchedAt = new Date().toISOString(), centre?: [number, number]): AdmData {
  // Overpass can respond 200 with a runtime error and incomplete geometry.
  if ((j as { remark?: string })?.remark) throw new Error('Incomplete Overpass result');
  const timestamp = (j as { osm3s?: { timestamp_osm_base?: string } })?.osm3s?.timestamp_osm_base;
  if (timestamp != null) {
    const base = Date.parse(timestamp), received = Date.parse(fetchedAt);
    if (!Number.isFinite(base) || base > received + 300_000) throw new Error('Invalid Overpass timestamp');
    fetchedAt = new Date(Math.min(base, received)).toISOString();
  }
  const all = ((j as { elements?: OsmEl[] })?.elements ?? []).filter(e => e && e.tags && (e.tags.aeroway || e.tags['area:aeroway']));
  const lines = all.flatMap(e => {
    if (e.type !== 'way') return [];
    const pts = geo(e.geometry), kind = pts.length >= 2 ? wayKind(e.tags!, isRing(pts)) : null;
    return kind ? [{ e, pts, ...kind }] : [];
  });
  const uses = new Map<number, number>();
  for (const { e } of lines) for (const n of new Set(e.nodes ?? [])) uses.set(n, (uses.get(n) ?? 0) + 1);
  const ways: AdmWay[] = [];
  const bounds: Array<{ w: AdmWay; icao: string }> = [];
  const width = (t: Record<string, string>) => { const w = Number.parseFloat(t.width ?? ''); return Number.isFinite(w) && w > 0 && w < 200 ? { w: Math.round(w) } : {}; };
  for (const { e, pts, k, area } of lines) {
    const t = e.tags!;
    if (k === 'bound') { bounds.push({ w: { k, ref: '', area: true, c: flat(ring(pts, 8)) }, icao: (t.icao ?? '').toUpperCase() }); continue; }
    const keep = (e.nodes ?? []).map(n => (uses.get(n) ?? 0) > 1);
    const s = area ? ring(pts, 3) : k === 'hold' ? pts : simplify(pts, keep.length === pts.length ? keep : [], 1.5);
    ways.push({ k, ...naming(t, k), ...(area ? { area: true } : {}), ...(k === 'rwy' || k === 'twy' || k === 'tl' || k === 'stop' ? width(t) : {}), ...(k === 'hold' ? holdType(t) : {}), c: flat(s) });
  }
  // multipolygons (a terminal in several parts, an apron with islands): one feature per outer ring, with its holes
  for (const e of all) {
    if (e.type !== 'relation') continue;
    const t = e.tags!, kind = wayKind(t, true);
    if (!kind?.area) continue;
    const part = (role: string) => joinRings((e.members ?? []).filter(m => m.type === 'way' && (m.role || 'outer') === role).map(m => geo(m.geometry)));
    const tol = kind.k === 'bound' ? 8 : 3;
    const inner = part('inner').map(p => flat(ring(p, tol)));
    for (const o of part('outer')) {
      const c = flat(ring(o, tol)), h = inner.filter(x => inRing(x[0], x[1], c));
      const w: AdmWay = { k: kind.k, ...naming(t, kind.k), area: true, c, ...(h.length ? { h } : {}) };
      if (kind.k === 'bound') bounds.push({ w: { ...w, ref: '' }, icao: (t.icao ?? '').toUpperCase() }); else ways.push(w);
    }
  }
  // points: stands and gates with their numbers, the tower, helipads; a holding position becomes a bar across its taxiway
  const onTwy = new Map<number, { g: Array<[number, number]>; i: number; half: number }>();
  for (const { e, pts, k } of lines) {
    if (k !== 'twy' && k !== 'tl') continue;
    const w = Number.parseFloat(e.tags!.width ?? '');
    (e.nodes ?? []).forEach((n, i) => { if ((e.nodes ?? []).length === pts.length && !onTwy.has(n)) onTwy.set(n, { g: pts, i, half: (Number.isFinite(w) && w > 0 && w < 200 ? w : ADM_WIDTH[k]) / 2 }); });
  }
  for (const e of all) {
    if (e.type !== 'node' || e.lat == null || e.lon == null) continue;
    const t = e.tags!, a = t.aeroway, at = [r6(e.lon), r6(e.lat)];
    if (a === 'gate' || a === 'parking_position') { const k = a === 'gate' ? 'gate' : 'stand', n = naming(t, k); if (n.ref) ways.push({ k, ref: n.ref.slice(0, 8), c: at }); }
    else if (a === 'tower' || a === 'control_tower') ways.push({ k: 'twr', ref: '', c: at });
    else if (a === 'helipad') ways.push({ k: 'heli', ref: (t.ref ?? '').trim(), c: at });
    else if (a === 'holding_position') {
      const on = onTwy.get(e.id);
      if (!on) continue;
      const p = on.g[Math.max(0, on.i - 1)], q = on.g[Math.min(on.g.length - 1, on.i + 1)], kx = mLon(e.lat);
      const dx = (q[0] - p[0]) * kx, dy = (q[1] - p[1]) * M_LAT, L = Math.hypot(dx, dy);
      if (L < 0.5) continue;
      const nx = ((-dy / L) * on.half) / kx, ny = ((dx / L) * on.half) / M_LAT;
      ways.push({ k: 'hold', ref: '', ...holdType(t), c: [r6(e.lon + nx), r6(e.lat + ny), r6(e.lon - nx), r6(e.lat - ny)] });
    }
  }
  // the airport's own boundary: tagged with its ICAO code, else the one around the reference point, else the largest
  const size = (c: number[]) => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (let i = 0; i + 1 < c.length; i += 2) { x0 = Math.min(x0, c[i]); x1 = Math.max(x1, c[i]); y0 = Math.min(y0, c[i + 1]); y1 = Math.max(y1, c[i + 1]); } return (x1 - x0) * (y1 - y0); };
  const main = bounds.find(b => b.icao === icao.toUpperCase())
    ?? (centre ? bounds.find(b => inRing(centre[0], centre[1], b.w.c)) : undefined)
    ?? (centre ? undefined : [...bounds].sort((a, b) => size(b.w.c) - size(a.w.c))[0]);
  if (!main) return { v: ADM_V, icao, fetchedAt, source: ADM_SOURCE, ways };
  const near = (w: AdmWay) => { for (let i = 0; i + 1 < w.c.length; i += 2) if (inRing(w.c[i], w.c[i + 1], main.w.c)) return true; return ringDist(w.c[0], w.c[1], main.w.c) <= 300; };
  return { v: ADM_V, icao, fetchedAt, source: ADM_SOURCE, ways: [main.w, ...ways.filter(w => !OUTSIDE.has(w.k) || near(w))] };
}

/** The same diagram as the copies made before 1.57 hold it, for pages still open on an older version of the app. */
export const admV1 = (d: AdmData): AdmData => ({
  icao: d.icao, fetchedAt: d.fetchedAt, source: d.source, ...(d.error ? { error: d.error } : {}),
  ways: d.ways.filter(w => (w.k === 'rwy' || w.k === 'twy' || w.k === 'tl' || w.k === 'apron' || w.k === 'term') && w.c.length >= 4).map(({ h: _h, t: _t, ...w }) => w),
});

// ---------------------------------------------------------------- refs

/** "06L/24R" and "6L/24R" match; "A;B" is two taxiways. */
export const normRwy = (s: string) => s.toUpperCase().replace(/\bRWY\s*/, '').split('/').map(x => x.trim().replace(/^0(?=\d)/, '')).sort().join('/');
export const refsOf = (w: AdmWay) => w.ref.toUpperCase().split(/\s*[;,]\s*/).filter(Boolean);
/** The way is (one end of) the runway named: "06L/24R" matches a way "06L/24R", "24R" or "6L". */
const rwyMatch = (w: AdmWay, rwy: string) => { const want = normRwy(rwy).split('/'); return refsOf(w).some(r => normRwy(r).split('/').some(e => want.includes(e))); };

// ---------------------------------------------------------------- runways as drawn

/**
 * One runway, as one straight piece of pavement: OpenStreetMap often splits a runway into several ways and leaves
 * the extensions and the stretches before a displaced threshold without a designator; those untagged pieces lying
 * in line with a designated runway (within 20 m of its axis, within 3°, touching its ends) belong to it.
 * `ends` are the two extremities on the axis (flat lon,lat pairs), `ways` the indices of the ways in d.ways.
 */
export interface AdmRunway {
  /** designators normalized for matching ("24R/6L"), '' when mapped without one */
  ref: string;
  /** as mapped, for labels ("06L/24R") */
  name: string;
  ends: [[number, number], [number, number]]; ways: number[];
}

/** A runway from the bundled threshold data, ends with coordinates. */
export type BundledRunway = { ends: Array<{ id: string; lat: number | null; lon: number | null }> };

/**
 * bundled: the airport's runways from the bundled threshold data, when at hand. An untagged piece then joins a
 * runway only if it stays within that runway's bundled length (+30 m): some untagged "runway" pieces are blast pads
 * or stopways, and the bundled lengths are close to the published ones where the OpenStreetMap split is not.
 */
export function runwaysOf(d: AdmData, bundled?: BundledRunway[]): AdmRunway[] {
  const lines = d.ways.map((w, i) => ({ w, i })).filter(x => x.w.k === 'rwy' && !x.w.area && x.w.c.length >= 4);
  if (!lines.length) return [];
  const lat0 = lines[0].w.c[1], kx = mLon(lat0);
  const toM = (p: P): P => [p[0] * kx, p[1] * M_LAT];
  const toLL = (m: P): [number, number] => [m[0] / kx, m[1] / M_LAT];
  const groups = new Map<string, number[]>();
  for (const x of lines) if (x.w.ref) { const k = normRwy(refsOf(x.w)[0] ?? x.w.ref); (groups.get(k) ?? groups.set(k, []).get(k)!).push(x.i); }
  const loose = new Set(lines.filter(x => !x.w.ref).map(x => x.i));
  const out: AdmRunway[] = [];
  const build = (ref: string, idx: number[]) => {
    const name = idx.map(i => d.ways[i].ref).find(Boolean) ?? '';
    const pts = idx.flatMap(i => ptsOf(d.ways[i]).map(toM));
    let a = pts[0], b = pts[0], far = 0;
    for (const p of pts) for (const q of pts) { const dd = Math.hypot(p[0] - q[0], p[1] - q[1]); if (dd > far) { far = dd; a = p; b = q; } }
    if (far < 1) return;
    const u: P = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
    const along = (p: P) => (p[0] - a[0]) * u[0] + (p[1] - a[1]) * u[1];
    const beside = (p: P) => Math.abs((p[0] - a[0]) * u[1] - (p[1] - a[1]) * u[0]);
    let lo = Math.min(...pts.map(along)), hi = Math.max(...pts.map(along));
    // the bundled runway of the same name, projected on this axis
    const want = ref ? ref.split('/') : [];
    const br = want.length ? bundled?.find(r => r.ends.length === 2 && r.ends.every(e => e.lat != null && e.lon != null) && r.ends.some(e => want.includes(normRwy(e.id)))) : undefined;
    const bs = br?.ends.map(e => along(toM([e.lon!, e.lat!])));
    const [bLo, bHi] = bs ? [Math.min(...bs) - 30, Math.max(...bs) + 30] : [-Infinity, Infinity];
    for (let grew = true; grew;) {
      grew = false;
      for (const i of [...loose]) {
        const q = ptsOf(d.ways[i]).map(toM);
        const s = q.map(along), qlen = Math.hypot(q[q.length - 1][0] - q[0][0], q[q.length - 1][1] - q[0][1]);
        const ang = qlen > 30 ? Math.acos(Math.min(1, Math.abs(((q[q.length - 1][0] - q[0][0]) * u[0] + (q[q.length - 1][1] - q[0][1]) * u[1]) / qlen))) * 180 / Math.PI : 0;
        const touches = Math.min(...s) <= hi + 50 && Math.max(...s) >= lo - 50;
        if (q.every(p => beside(p) <= 20) && ang <= 3 && touches && Math.min(...s) >= bLo && Math.max(...s) <= bHi) {
          loose.delete(i); idx.push(i); lo = Math.min(lo, ...s); hi = Math.max(hi, ...s); grew = true;
        }
      }
    }
    out.push({ ref, name, ways: idx, ends: [toLL([a[0] + u[0] * lo, a[1] + u[1] * lo]), toLL([a[0] + u[0] * hi, a[1] + u[1] * hi])] });
  };
  for (const [ref, idx] of groups) build(ref, [...idx]);
  // runways mapped with no designator at all: each remaining piece with the ones in line with it
  while (loose.size) { const i = loose.values().next().value as number; loose.delete(i); build('', [i]); }
  return out;
}

/** Is the runway (as drawn) one of the runway ends listed (in use, say)? */
export const runwayIn = (r: AdmRunway, ends: string[]) => !!r.ref && r.ref.split('/').some(e => ends.some(x => normRwy(x) === e));

/** The runway named ("24R", "06L/24R", "6L") among the runways as drawn, or null. */
export function runwayNamed(rs: AdmRunway[], rwy: string): AdmRunway | null {
  const want = normRwy(rwy).split('/');
  return rs.find(r => r.ref && r.ref.split('/').some(e => want.includes(e))) ?? null;
}

/**
 * The runway as drawn that is the one given by its two ends (bundled threshold data): same designator, or failing
 * that the piece lying along it (both ends within 100 m of its axis, within 5°). Null when the map data has none.
 */
export function runwayFor(rs: AdmRunway[], a: { id: string; lat: number; lon: number }, b: { id: string; lat: number; lon: number }): AdmRunway | null {
  const byName = runwayNamed(rs, `${a.id}/${b.id}`);
  if (byName) return byName;
  const kx = mLon(a.lat), m = (lon: number, lat: number): P => [lon * kx, lat * M_LAT];
  const A = m(a.lon, a.lat), B = m(b.lon, b.lat);
  for (const r of rs) {
    const p = m(...r.ends[0]), q = m(...r.ends[1]), L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (L < 1) continue;
    const u: P = [(q[0] - p[0]) / L, (q[1] - p[1]) / L];
    const beside = (x: P) => Math.abs((x[0] - p[0]) * u[1] - (x[1] - p[1]) * u[0]);
    const LB = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const ang = Math.acos(Math.min(1, Math.abs(((B[0] - A[0]) * u[0] + (B[1] - A[1]) * u[1]) / LB))) * 180 / Math.PI;
    if (beside(A) <= 100 && beside(B) <= 100 && ang <= 5) return r;
  }
  return null;
}

// ---------------------------------------------------------------- bundled runway ends aligned on the diagram

const rad = Math.PI / 180;
/** Initial true bearing from p to q (degrees). */
export function bearingTo(p: LatLon, q: LatLon): number {
  const [f1, f2, dl] = [p[0] * rad, q[0] * rad, (q[1] - p[1]) * rad];
  return (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) / rad + 360) % 360;
}

type End = { id: string; lat: number | null; lon: number | null; hdgTrue: number | null };
type LatLon = [number, number];
/** The two ends of a runway as drawn on the diagram, in the order of the bundled ends (a, b), or null. */
export function alignedEnds<E extends End>(rs: AdmRunway[], a: E, b: E): [E, E] | null {
  if (a.lat == null || a.lon == null || b.lat == null || b.lon == null) return null;
  const r = runwayFor(rs, { id: a.id, lat: a.lat, lon: a.lon }, { id: b.id, lat: b.lat, lon: b.lon });
  if (!r) return null;
  const [e0, e1] = r.ends.map(e => [e[1], e[0]] as LatLon);
  const d2 = (p: LatLon) => (p[0] - a.lat!) ** 2 + ((p[1] - a.lon!) * Math.cos(a.lat! * rad)) ** 2;
  const [pa, pb] = d2(e0) <= d2(e1) ? [e0, e1] : [e1, e0];
  return [{ ...a, lat: pa[0], lon: pa[1], hdgTrue: bearingTo(pa, pb) }, { ...b, lat: pb[0], lon: pb[1], hdgTrue: bearingTo(pb, pa) }];
}

// ---------------------------------------------------------------- NOTAM closures

export type ClosureState = 'now' | 'later' | 'restricted';
export interface AdmClosure {
  notam: string; kind: 'rwy' | 'twy'; ref: string; state: ClosureState;
  /** A D) schedule could not be expanded: its validity covers this time, but closure activity is uncertain. */
  scheduleUnknown?: boolean;
  /** whole runway / taxiway, a part of it, or a part we could not place (shown as the whole, marked) */
  part: 'whole' | 'segment' | 'unplaced';
  /** e.g. "BTN TWY B AND TWY C", "W OF TWY B" */
  where?: string;
  start: string | null; end: string | null; text: string;
  /** drawn stretches, flat coordinates; empty when the runway / taxiway is not in the map data */
  lines: number[][];
}

type P = [number, number];
const key = (p: P) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
const ptsOf = (w: AdmWay): P[] => { const o: P[] = []; for (let i = 0; i + 1 < w.c.length; i += 2) o.push([w.c[i], w.c[i + 1]]); return o; };
const dist = (a: P, b: P) => Math.hypot((a[0] - b[0]) * mLon(a[1]), (a[1] - b[1]) * M_LAT);

/** Graph of one taxiway (all its ways): nodes by coordinate, edges between consecutive points. */
function graphOf(ways: AdmWay[]) {
  const nodes = new Map<string, P>(), adj = new Map<string, Array<{ to: string; d: number }>>();
  for (const w of ways) {
    const p = ptsOf(w);
    for (let i = 0; i < p.length; i++) {
      nodes.set(key(p[i]), p[i]);
      if (i) {
        const a = key(p[i - 1]), b = key(p[i]), d = dist(p[i - 1], p[i]);
        (adj.get(a) ?? adj.set(a, []).get(a)!).push({ to: b, d });
        (adj.get(b) ?? adj.set(b, []).get(b)!).push({ to: a, d });
      }
    }
  }
  return { nodes, adj };
}
/** Reach (m) within which a taxiway that ends beside another one, with no point in common, counts as joining it. */
const TOUCH_M = 5;
/** Where a–b and c–d cross (their ends included), or null. */
function crossPt(a: P, b: P, c: P, d: P): P | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
  if (!den) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * rx, a[1] + t * ry] : null;
}
/** Each edge of the graph once. */
function edgesOf(g: ReturnType<typeof graphOf>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [a, es] of g.adj) for (const e of es) if (a < e.to) out.push([a, e.to]);
  return out;
}
/**
 * Where the taxiway meets other taxiways it shares no point with: where the lines cross, where one of the others ends
 * on it, where it ends on one of them (within TOUCH_M). OpenStreetMap ties ways together with common points, but a
 * taxiway placed by hand, or cut where a name changes, meets its neighbours between two points.
 */
function meetings(g: ReturnType<typeof graphOf>, other: AdmWay[]): P[] {
  const out: P[] = [];
  const add = (p: P) => { if (!out.some(q => dist(p, q) < 1)) out.push(p); };
  const edges = edgesOf(g).map(([a, b]) => [g.nodes.get(a)!, g.nodes.get(b)!] as [P, P]);
  const ends = [...g.adj].filter(([, es]) => es.length === 1).map(([k]) => g.nodes.get(k)!);
  for (const w of other) {
    const q = ptsOf(w);
    if (w.area || (w.k !== 'twy' && w.k !== 'tl') || q.length < 2) continue;
    for (let i = 1; i < q.length; i++) for (const [a, b] of edges) { const x = crossPt(a, b, q[i - 1], q[i]); if (x) add(x); }
    for (const e of [q[0], q[q.length - 1]]) if (edges.some(([a, b]) => segDist(e, a, b) <= TOUCH_M)) add(e);
    for (const e of ends) for (let i = 1; i < q.length; i++) if (segDist(e, q[i - 1], q[i]) <= TOUCH_M) { add(e); break; }
  }
  return out;
}
/** The point of the graph at p, a place on one of its edges: an end of that edge within 1 m, else a point cut into it. */
function nodeAt(g: ReturnType<typeof graphOf>, p: P): string | null {
  let best: { a: string; b: string; d: number } | null = null;
  for (const [a, b] of edgesOf(g)) { const d = segDist(p, g.nodes.get(a)!, g.nodes.get(b)!); if (!best || d < best.d) best = { a, b, d }; }
  if (!best) return null;
  const pa = g.nodes.get(best.a)!, pb = g.nodes.get(best.b)!, k = mLon(p[1]);
  const dx = (pb[0] - pa[0]) * k, dy = (pb[1] - pa[1]) * M_LAT, L = dx * dx + dy * dy;
  const tt = L ? Math.max(0, Math.min(1, (((p[0] - pa[0]) * k) * dx + ((p[1] - pa[1]) * M_LAT) * dy) / L)) : 0;
  const q: P = [Math.round((pa[0] + tt * (pb[0] - pa[0])) * 1e6) / 1e6, Math.round((pa[1] + tt * (pb[1] - pa[1])) * 1e6) / 1e6];
  if (dist(q, pa) < 1) return best.a;
  if (dist(q, pb) < 1) return best.b;
  const kq = key(q);
  if (!g.nodes.has(kq)) g.nodes.set(kq, q);
  const cut = (from: string, to: string) => { const l = g.adj.get(from) ?? [], i = l.findIndex(e => e.to === to); if (i >= 0) l.splice(i, 1); };
  const link = (x: string, y: string) => {
    const d = dist(g.nodes.get(x)!, g.nodes.get(y)!);
    (g.adj.get(x) ?? g.adj.set(x, []).get(x)!).push({ to: y, d });
    (g.adj.get(y) ?? g.adj.set(y, []).get(y)!).push({ to: x, d });
  };
  cut(best.a, best.b); cut(best.b, best.a); link(best.a, kq); link(kq, best.b);
  return kq;
}
/** Points of the taxiway where it meets another feature: the points they have in common; else, for another taxiway,
 *  where the two lines meet (the taxiway gets a point there); else its points within 60 m of the feature. */
function junctions(g: ReturnType<typeof graphOf>, other: AdmWay[]): string[] {
  const otherKeys = new Set(other.flatMap(w => ptsOf(w).map(key)));
  const shared = [...g.nodes.keys()].filter(k => otherKeys.has(k));
  if (shared.length) return shared;
  const met = meetings(g, other).map(p => nodeAt(g, p)).filter((k): k is string => k != null);
  if (met.length) return [...new Set(met)];
  // runway drawn as an area, or crossing without a shared node: the taxiway points within 60 m of it
  const near: Array<[string, number]> = [];
  for (const [k, p] of g.nodes) {
    let dm = Infinity;
    for (const w of other) { const q = ptsOf(w); for (let i = 1; i < q.length; i++) dm = Math.min(dm, segDist(p, q[i - 1], q[i])); if (q.length === 1) dm = Math.min(dm, dist(p, q[0])); }
    if (dm <= 60) near.push([k, dm]);
  }
  return near.sort((a, b) => a[1] - b[1]).map(([k]) => k);
}
/** Distance (m) from p to the segment a–b. */
function segDist(p: P, a: P, b: P): number {
  const k = mLon(p[1]);
  const [px, py, ax, ay, bx, by] = [p[0] * k, p[1] * M_LAT, a[0] * k, a[1] * M_LAT, b[0] * k, b[1] * M_LAT];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const tt = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - (ax + tt * dx), py - (ay + tt * dy));
}
/** Shortest path between any node of `from` and any of `to` (Dijkstra); returns the node keys in order. */
function path(g: ReturnType<typeof graphOf>, from: string[], to: string[]): string[] | null {
  const goal = new Set(to), dist0 = new Map<string, number>(), prev = new Map<string, string>(), done = new Set<string>();
  for (const f of from) dist0.set(f, 0);
  while (true) {
    let u: string | null = null, du = Infinity;
    for (const [k, d] of dist0) if (!done.has(k) && d < du) { du = d; u = k; }
    if (u == null) return null;
    if (goal.has(u)) { const out = [u]; while (prev.has(out[0])) out.unshift(prev.get(out[0])!); return out; }
    done.add(u);
    for (const e of g.adj.get(u) ?? []) { const nd = du + e.d; if (nd < (dist0.get(e.to) ?? Infinity)) { dist0.set(e.to, nd); prev.set(e.to, u); } }
  }
}
/** Edges of the taxiway lying on one side of a junction (N/S/E/W), as polylines. */
function side(g: ReturnType<typeof graphOf>, at: string[], dir: string): number[][] {
  const j = at.map(k => g.nodes.get(k)!).filter(Boolean);
  if (!j.length) return [];
  const c: P = [j.reduce((s, p) => s + p[0], 0) / j.length, j.reduce((s, p) => s + p[1], 0) / j.length];
  const d = dir[0];
  const on = (p: P) => (d === 'N' ? p[1] > c[1] : d === 'S' ? p[1] < c[1] : d === 'E' ? p[0] > c[0] : p[0] < c[0]);
  const out: number[][] = [], seen = new Set<string>();
  for (const [a, es] of g.adj) for (const e of es) {
    const id = a < e.to ? `${a}|${e.to}` : `${e.to}|${a}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const pa = g.nodes.get(a)!, pb = g.nodes.get(e.to)!;
    if (on([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2])) out.push([...pa, ...pb]);
  }
  return out;
}

const TWY_ID = '[A-Z]{1,2}(?:\\d{1,2}[A-Z]?)?';
const REF = `(?:(TWY|RWY)\\s+)?(\\d{2}[LRC]?(?:\\/\\d{2}[LRC]?)?|${TWY_ID})`;
const simpleRef = (s: string) => new RegExp(`^${REF}$`).exec(s);
/** Only a complete runway/taxiway reference can be a junction. Keep other boundaries as written, including
 * aprons, holding bays and distance offsets: e.g. 1035FT must never become runway 10. */
const closureRef = (s: string) => {
  const value = s.trim(), m = simpleRef(value);
  return m ? `${m[1] ?? (/^\d/.test(m[2]) ? 'RWY' : 'TWY')} ${m[2]}` : value;
};
const restrictedText = (T: string) => /\bCLSD\s+(?:TO|FOR)\b|\bAVBL\s+(?:ONLY|FOR)\b|\bEXC\b|\bNOT AVBL TO\b/.test(T);

/** What a NOTAM closes: taxiways (whole, between two features, or on one side), runways. */
export function closedItems(text: string, category: string): Array<{ kind: 'rwy' | 'twy'; ref: string; between?: [string, string]; side?: [string, string]; restricted: boolean }> {
  const T = text.toUpperCase().replace(/\s+/g, ' ');
  if (!/\bCLSD\b|\bCLOSED\b/.test(T)) return [];
  const restricted = restrictedText(T);
  const out: ReturnType<typeof closedItems> = [];
  const seen = new Set<string>();
  const add = (x: ReturnType<typeof closedItems>[number]) => { const k = JSON.stringify(x); if (!seen.has(k)) { seen.add(k); out.push(x); } };
  if (category === 'RWY_PARTIAL') return out;
  if (category === 'RWY_CLOSURE' || category === 'RWY') {
    const limited = category === 'RWY' || /\b(?:EXC|NOT AVBL TO)\b/.test(T);
    for (const c of runwayClosures(T)) if (c.state !== 'partial') add({ kind: 'rwy', ref: c.ref, restricted: limited || c.state === 'restricted' });
    return out;
  }
  if (category !== 'TWY' && !/\bTWY\b/.test(T)) return out;
  // the phrases placing a part are taken out before looking for whole taxiways ("… AND TWY C CLSD")
  let rest = T;
  // Consume complete boundary expressions, not just a recognizable prefix. A comma, closure statement or a
  // further "AND TWY ..." separates subjects; the AND between the two boundaries is consumed by btn itself.
  // This preserves unsupported boundary text so the diagram can explicitly mark its extent unplaced.
  const boundary = '((?:(?![,;]|\\.(?:\\s|$)|\\b(?:CLSD|CLOSED)\\b).)+?)';
  const endPart = `(?=\\s*(?:[,;]|\\.(?:\\s|$)|(?:CLSD|CLOSED)\\b|AND\\s+TWY\\s+${TWY_ID}(?![A-Z0-9])|$))`;
  const mask = (s: string) => { rest = rest.replace(s, /\b(?:CLSD|CLOSED)\b/.test(s) ? ' CLSD ' : ' '); };
  // TWY A BTN TWY B AND TWY C / TWY A FM TWY B TO RWY 06L — before or after CLSD
  const btn = new RegExp(`\\bTWY\\s+(${TWY_ID})(?![A-Z0-9])\\s+(?:(?:CLSD|CLOSED)\\s+)?(?:BTN|BETWEEN|FM|FROM)\\s+${boundary}\\s+(?:AND|TO)\\s+${boundary}${endPart}`, 'g');
  for (const m of T.matchAll(btn)) {
    mask(m[0]);
    add({ kind: 'twy', ref: m[1], between: [closureRef(m[2]), closureRef(m[3])], restricted });
  }
  // TWY A W OF TWY B
  const of = new RegExp(`\\bTWY\\s+(${TWY_ID})(?![A-Z0-9])\\s+(?:(?:CLSD|CLOSED)\\s+)?(N|S|E|W|NORTH|SOUTH|EAST|WEST)\\s+OF\\s+${boundary}${endPart}`, 'g');
  for (const m of [...rest.matchAll(of)]) {
    mask(m[0]);
    add({ kind: 'twy', ref: m[1], side: [m[2][0], closureRef(m[3])], restricted });
  }
  // TWY A, B AND TWY C CLSD (whole); a list left dangling by a phrase taken out above still counts
  // ("TWY F1, TWY F BTN TWY T AND TWY FA CLSD" → F1 whole, F between T and FA)
  const list = new RegExp(`\\bTWY\\s+((?:${TWY_ID})(?:\\s*(?:,|AND)\\s*(?:TWY\\s+)?(?:${TWY_ID}))*)(?:\\s*(?:,|\\bAND\\b))*\\s+(?:CLSD|CLOSED)\\b`, 'g');
  for (const m of rest.matchAll(list)) for (const r of m[1].split(/\s*(?:,|AND)\s*(?:TWY\s+)?/)) if (r && !/^(BTN|AND|FM|TO)$/.test(r)) add({ kind: 'twy', ref: r, restricted });
  return out;
}

/** The closures in force now or starting within `aheadH` hours, placed on the diagram. */
export function admClosures(d: AdmData | null, notams: Notam[], now: number, aheadH = 24, bundled?: BundledRunway[]): AdmClosure[] {
  const out: AdmClosure[] = [];
  let rws: AdmRunway[] | undefined;
  for (const n of notams) {
    if (!['RWY_CLOSURE', 'RWY', 'TWY'].includes(n.category)) continue;
    const active = isActiveAt(n, now);
    const next = active ? null : n.intervals.map(i => Date.parse(i.start)).filter(s => s > now && s < now + aheadH * 3600_000).sort((a, b) => a - b)[0] ?? null;
    if (!active && next == null) continue;
    const cur = n.intervals.find(i => Date.parse(i.start) <= (next ?? now) && (!i.end || Date.parse(i.end) > (next ?? now)));
    for (const it of closedItems(n.text, n.category)) {
      const state: ClosureState = it.restricted ? 'restricted' : active ? 'now' : 'later';
      const where = it.between ? `BTN ${it.between[0]} AND ${it.between[1]}` : it.side ? `${it.side[0]} OF ${it.side[1]}` : undefined;
      const base = { notam: n.id, kind: it.kind, ref: it.ref, state, start: cur?.start ?? null, end: cur?.end ?? null, text: n.text, ...(where ? { where } : {}) };
      if (!d) { out.push({ ...base, part: it.between || it.side ? 'segment' : 'whole', lines: [] }); continue; }
      if (it.kind === 'rwy') {
        // the whole runway as drawn (its untagged extensions included), as one straight line
        const r = runwayNamed(rws ??= runwaysOf(d, bundled), it.ref);
        out.push({ ...base, part: 'whole', lines: r ? [[...r.ends[0], ...r.ends[1]]] : [] });
        continue;
      }
      const ws = d.ways.filter(w => (w.k === 'twy' || w.k === 'tl') && refsOf(w).includes(it.ref));
      if (!ws.length) {
        out.push({ ...base, part: where ? 'segment' : 'whole', lines: [] });
        continue;
      }
      const feature = (f: string): AdmWay[] => {
        const m = simpleRef(f);
        if (!m?.[1]) return []; // an offset or unnamed boundary cannot be located as a simple junction
        const [, k, r] = m;
        return k === 'RWY' ? d.ways.filter(w => w.k === 'rwy' && rwyMatch(w, r)) : d.ways.filter(w => (w.k === 'twy' || w.k === 'tl') && refsOf(w).includes(r));
      };
      if (it.between) {
        const g = graphOf(ws);
        const a = junctions(g, feature(it.between[0])), b = junctions(g, feature(it.between[1]));
        const p = a.length && b.length ? path(g, a, b) : null;
        if (p && p.length > 1) out.push({ ...base, part: 'segment', where: `BTN ${it.between[0]} AND ${it.between[1]}`, lines: [p.flatMap(k => g.nodes.get(k)!)] });
        else out.push({ ...base, part: 'unplaced', where: `BTN ${it.between[0]} AND ${it.between[1]}`, lines: ws.map(w => w.c) });
      } else if (it.side) {
        const g = graphOf(ws);
        const at = junctions(g, feature(it.side[1]));
        const lines = at.length ? side(g, at, it.side[0]) : [];
        const where = `${it.side[0]} OF ${it.side[1]}`;
        out.push(lines.length ? { ...base, part: 'segment', where, lines } : { ...base, part: 'unplaced', where, lines: ws.map(w => w.c) });
      } else out.push({ ...base, part: 'whole', lines: ws.map(w => w.c) });
    }
  }
  return out;
}

/**
 * The airport's available NOTAM closures at one selected instant. The caller scopes the notices to the airport;
 * this deliberately includes no look-ahead and preserves the inclusive start / exclusive end of each period.
 * An unparsed D) schedule is a possible restriction within its validity, never a confirmed red closure.
 */
export function admClosuresAtTime(d: AdmData | null, notams: Notam[], at: number, bundled?: BundledRunway[]): AdmClosure[] {
  const uncertain = new Set(notams.filter(n => n.scheduleParsed === false).map(n => n.id));
  return admClosures(d, notams, at, 0, bundled).map(c => uncertain.has(c.notam)
    ? { ...c, state: 'restricted', scheduleUnknown: true }
    : c);
}

/** Search radius around the airport reference point that covers its runways (m). */
export function admRadius(ap: { lat: number; lon: number; runways: Array<{ ends: Array<{ lat: number | null; lon: number | null }> }> }): number {
  let r = 0;
  for (const rw of ap.runways) for (const e of rw.ends) if (e.lat != null && e.lon != null) r = Math.max(r, dist([ap.lon, ap.lat], [e.lon, e.lat]));
  return Math.min(8000, Math.max(1500, r + 1200));
}
