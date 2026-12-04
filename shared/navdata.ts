// Enroute waypoints and radio navaids for the map ("Waypoints & navaids"). Display only — not for navigation.
// Sources, in order of preference for a position:
//   1. Designated Airspace Handbook (Transport Canada / NAV CANADA, free, 56-day): the Canadian low-level fixes and the
//      navaids that define the low-level airways and fixed RNAV routes (Part 2). Stored sealed, served behind the
//      passcode (server/privateData.ts), merged here in the browser.
//   2. FAA Aeronautical Information Services ArcGIS services DesignatedPoints, NAVAIDSystem and NavaidComponents
//      (public domain, each AIRAC cycle): every point and navaid charted on the US enroute low/high charts, including
//      the Canadian points near the border that those charts show. Fetched by the server.
//   3. OurAirports navaids.csv (public domain, community-maintained, NOT official): the other Canadian navaids, with
//      identifier and frequency. Each one says so on hover; the DAH confirms 76 of them.
// The Canadian high-level structure (Q routes, most high waypoints) is only on NAV CANADA's licensed charts and data,
// so it is not here; the layer says so.

export type Strata = 'lo' | 'hi' | 'both';
/** RNAV waypoint (4-point star), named fix / reporting point (triangle), computer navigation fix (small cross). */
export type PointKind = 'rnav' | 'fix' | 'cnf';
export type NavaidType = 'VOR' | 'VORDME' | 'VORTAC' | 'TACAN' | 'DME' | 'NDB' | 'NDBDME';
export type PointSrc = 'faa' | 'dah' | 'dah+faa';
export type NavaidSrc = 'faa' | 'oa' | 'dah';

export interface NavPoint {
  id: string; lat: number; lon: number;
  lo: boolean; hi: boolean;
  kind: PointKind;
  /** compulsory reporting point */
  comp: boolean;
  ca: boolean;
  src: PointSrc;
  /** DAH and FAA both list it: distance between their positions (NM) */
  diffNm?: number;
}
export interface Navaid {
  id: string | null; name: string; type: NavaidType; lat: number; lon: number;
  lo: boolean; hi: boolean;
  freq: string | null; ch: string | null;
  ca: boolean;
  src: NavaidSrc;
  /** the DAH lists this aid (position from the DAH) */
  dah: boolean;
}

// ---------------------------------------------------------------- FAA (server side)

/** Bits of the compact wire format. */
export const F_LO = 1, F_HI = 2, F_COMP = 4, F_CA = 8;

/** DesignatedPoints TYPE_CODE → kind. NRS = Navigation Reference System (RNAV grid) waypoints. */
export function faaPointKind(code: string | null | undefined): PointKind {
  const c = (code ?? '').toUpperCase();
  if (c === 'WPT' || c === 'RNAV' || c === 'NRS') return 'rnav';
  if (c === 'CNF') return 'cnf';
  return 'fix';
}

/** NAVAIDSystem CLASS_TXT ("H-VORTACW", "L-VORW/DME", "MHW", "T-TACAN", "HW/LOM") → type. */
export function navaidTypeFromClass(cls: string | null | undefined): NavaidType | null {
  const c = (cls ?? '').toUpperCase();
  if (!c) return null;
  if (c.includes('VORTAC')) return 'VORTAC';
  if (c.includes('VOR')) return c.includes('DME') ? 'VORDME' : 'VOR';
  if (c.includes('TACAN')) return 'TACAN';
  if (/(^|-)DME/.test(c)) return 'DME';
  // NDB classes: H, HH, HW, MH, MHW, SABH, …, compass locators (LOM, LMM)
  if (/^(H|HH|HW|MH|MHW|SABH|LOM|LMM|COMLO|NDB)/.test(c.replace(/^[HLT]-/, ''))) return c.includes('DME') ? 'NDBDME' : 'NDB';
  return null;
}

/** "43-57-07.674N" → 43.952132 */
export function parseFaaDms(s: string | null | undefined): number | null {
  const m = /^(\d+)-(\d+)-([\d.]+)([NSEW])$/.exec((s ?? '').trim());
  if (!m) return null;
  const v = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  return m[4] === 'S' || m[4] === 'W' ? -v : v;
}

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const isCanada = (c: unknown) => /^(canada|ca)$/i.test(String(c ?? '').trim());
const one = (v: unknown) => v === 1 || v === '1' || v === true;

interface EsriFeature { attributes: Record<string, unknown>; geometry?: { x: number; y: number } | null }

/** [ident, lat, lon, flags, kind] */
export type WirePoint = [string, number, number, number, 'r' | 'f' | 'c'];
/** [ident, name, type, lat, lon, flags, frequency, channel] */
export type WireNavaid = [string, string, NavaidType, number, number, number, string | null, string | null];

/** DesignatedPoints features → wire rows. Only points charted on an enroute low or high chart (US or Alaska). */
export function faaPointsToWire(features: EsriFeature[]): WirePoint[] {
  const out: WirePoint[] = [];
  const seen = new Set<string>();
  for (const f of features) {
    const a = f.attributes ?? {};
    const id = String(a.IDENT ?? '').trim().toUpperCase();
    if (!id) continue;
    const lo = one(a.US_LOW) || one(a.AK_LOW), hi = one(a.US_HIGH) || one(a.AK_HIGH);
    if (!lo && !hi) continue;
    const lat = f.geometry?.y ?? parseFaaDms(a.LATITUDE as string), lon = f.geometry?.x ?? parseFaaDms(a.LONGITUDE as string);
    if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const key = `${id}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const comp = /^C/i.test(String(a.REPATC ?? ''));
    const kind = faaPointKind(a.TYPE_CODE as string);
    out.push([id, r5(lat), r5(lon), (lo ? F_LO : 0) | (hi ? F_HI : 0) | (comp ? F_COMP : 0) | (isCanada(a.COUNTRY) ? F_CA : 0), kind === 'rnav' ? 'r' : kind === 'cnf' ? 'c' : 'f']);
  }
  return out;
}

const fmtFreq = (type: NavaidType, f: unknown): string | null => {
  const n = Number(f);
  if (!Number.isFinite(n) || n <= 0) return null;
  return type === 'NDB' || type === 'NDBDME' ? String(Math.round(n)) : n.toFixed(2);
};

/** NAVAIDSystem + NavaidComponents features → wire rows. Closed and decommissioned aids are left out; the frequency
 *  and channel come from the components (VOR/NDB frequency, TACAN/DME channel). */
export function faaNavaidsToWire(systems: EsriFeature[], components: EsriFeature[]): WireNavaid[] {
  const comp = new Map<string, { freq: unknown; ch: string | null }>();
  for (const c of components) {
    const a = c.attributes ?? {};
    const sys = String(a.NAVSYS_ID ?? '').replace(/[{}]/g, '').toUpperCase();
    if (!sys) continue;
    const x = comp.get(sys) ?? { freq: null, ch: null };
    if (x.freq == null && a.FREQUENCY != null) x.freq = a.FREQUENCY;
    if (!x.ch && a.CHANNEL) x.ch = String(a.CHANNEL);
    comp.set(sys, x);
  }
  const out: WireNavaid[] = [];
  for (const s of systems) {
    const a = s.attributes ?? {};
    if (/^(CLOSED|DECOMM)/i.test(String(a.STATUS ?? ''))) continue;
    const id = String(a.IDENT ?? '').trim().toUpperCase();
    const type = navaidTypeFromClass(a.CLASS_TXT as string);
    if (!id || !type || !s.geometry) continue;
    const lo = one(a.US_LOW) || one(a.AK_LOW), hi = one(a.US_HIGH) || one(a.AK_HIGH);
    if (!lo && !hi) continue;
    const c = comp.get(String(a.GLOBAL_ID ?? '').replace(/[{}]/g, '').toUpperCase());
    const name = String(a.NAME_TXT ?? '').trim();
    out.push([id, name, type, r5(s.geometry.y), r5(s.geometry.x), (lo ? F_LO : 0) | (hi ? F_HI : 0) | (isCanada(a.COUNTRY) ? F_CA : 0), fmtFreq(type, c?.freq), c?.ch ?? (a.CHANNEL ? String(a.CHANNEL) : null)]);
  }
  return out;
}

// ---------------------------------------------------------------- merge (browser)

export interface FaaNavdata { updated: string | null; points: WirePoint[]; navaids: WireNavaid[] }
/** Sealed DAH extract: [name, province, lat, lon] fixes and [name, province, type, lat, lon] navaids. */
export interface DahNavdata { issue: number; effective: string; next: string; fixes: Array<[string, string, number, number]>; navaids: Array<[string, string, string, number, number]> }
/** OurAirports extract: [ident, name, type, lat, lon, structure (1 lo, 2 hi, 3 both), frequency, channel]. */
export interface OaNavdata { source: string; read: string; navaids: Array<[string, string, NavaidType, number, number, number, string | null, string | null]> }

export function distNm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const p1 = aLat * r, p2 = bLat * r, dp = (bLat - aLat) * r, dl = (bLon - aLon) * r;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Same kind of aid? A DAH "VOR" may be a VOR/DME or VORTAC; a "TACAN" may be the TACAN of a VORTAC. */
function sameFamily(dahType: string, t: NavaidType): boolean {
  switch (dahType.toUpperCase()) {
    case 'VOR': return t === 'VOR' || t === 'VORDME' || t === 'VORTAC';
    case 'VORTAC': return t === 'VORTAC' || t === 'VOR' || t === 'VORDME';
    case 'TACAN': return t === 'TACAN' || t === 'VORTAC';
    case 'DME': return t === 'DME' || t === 'VORDME' || t === 'VORTAC' || t === 'NDBDME';
    case 'NDB': return t === 'NDB' || t === 'NDBDME';
    default: return false;
  }
}
const DAH_TYPE: Record<string, NavaidType> = { VOR: 'VOR', VORTAC: 'VORTAC', TACAN: 'TACAN', DME: 'DME', NDB: 'NDB' };

export interface Merged { points: NavPoint[]; navaids: Navaid[]; counts: { faaPts: number; dahFixes: number; both: number; faaNav: number; oaNav: number; dahNav: number; dahConfirmed: number } }

/** One list of points and one of navaids from the three sources (any may be missing). */
export function mergeNavdata(faa: FaaNavdata | null, dah: DahNavdata | null, oa: OaNavdata | null): Merged {
  const points: NavPoint[] = [];
  const byId = new Map<string, NavPoint[]>();
  for (const [id, lat, lon, fl, k] of faa?.points ?? []) {
    const p: NavPoint = { id, lat, lon, lo: Boolean(fl & F_LO), hi: Boolean(fl & F_HI), comp: Boolean(fl & F_COMP), ca: Boolean(fl & F_CA), kind: k === 'r' ? 'rnav' : k === 'c' ? 'cnf' : 'fix', src: 'faa' };
    points.push(p);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id)!.push(p);
  }
  let both = 0;
  for (const [name, , lat, lon] of dah?.fixes ?? []) {
    const id = name.toUpperCase();
    // the same name in the FAA data within 5 NM is the same point: the DAH position (official Canadian) wins
    const twin = (byId.get(id) ?? []).find(p => distNm(p.lat, p.lon, lat, lon) < 5);
    if (twin) {
      twin.diffNm = Math.round(distNm(twin.lat, twin.lon, lat, lon) * 1000) / 1000;
      twin.lat = lat; twin.lon = lon; twin.lo = true; twin.ca = true; twin.src = 'dah+faa';
      both++;
    } else points.push({ id, lat, lon, lo: true, hi: false, comp: false, ca: true, kind: 'fix', src: 'dah' });
  }

  const navaids: Navaid[] = [];
  for (const [id, name, type, lat, lon, fl, freq, ch] of faa?.navaids ?? []) {
    navaids.push({ id, name, type, lat, lon, lo: Boolean(fl & F_LO), hi: Boolean(fl & F_HI), freq, ch, ca: Boolean(fl & F_CA), src: 'faa', dah: false });
  }
  let oaN = 0;
  for (const [id, name, type, lat, lon, use, freq, ch] of oa?.navaids ?? []) {
    // the FAA copy of a Canadian aid (same ident within 2 NM) is kept instead
    if (navaids.some(n => n.id === id && distNm(n.lat, n.lon, lat, lon) < 2)) continue;
    navaids.push({ id, name, type, lat, lon, lo: (use & 1) === 1, hi: (use & 2) === 2, freq, ch, ca: true, src: 'oa', dah: false });
    oaN++;
  }
  let confirmed = 0, dahOnly = 0;
  for (const [name, , dtype, lat, lon] of dah?.navaids ?? []) {
    let best: Navaid | null = null, bestD = 1;
    for (const n of navaids) {
      if (!sameFamily(dtype, n.type)) continue;
      const d = distNm(n.lat, n.lon, lat, lon);
      if (d < bestD) { best = n; bestD = d; }
    }
    if (best) { best.lat = lat; best.lon = lon; best.dah = true; best.lo = true; confirmed++; }
    else if (DAH_TYPE[dtype.toUpperCase()]) { navaids.push({ id: null, name, type: DAH_TYPE[dtype.toUpperCase()], lat, lon, lo: true, hi: false, freq: null, ch: null, ca: true, src: 'dah', dah: true }); dahOnly++; }
  }
  return { points, navaids, counts: { faaPts: faa?.points.length ?? 0, dahFixes: dah?.fixes.length ?? 0, both, faaNav: faa?.navaids.length ?? 0, oaNav: oaN, dahNav: dahOnly, dahConfirmed: confirmed } };
}

/** Shown for the chosen structure? */
export const inStrata = (x: { lo: boolean; hi: boolean }, s: Strata) => (s === 'both' ? x.lo || x.hi : s === 'lo' ? x.lo : x.hi);

/** Lowest map zoom at which each class is drawn, and at which names are written. */
export const NAV_ZOOM = { navaids: 5, points: 6, navaidLabels: 6, pointLabels: 8 } as const;

/** A DAH extract past its next issue date is out of date. */
export function dahExpired(dah: Pick<DahNavdata, 'next'> | null, now = Date.now()): boolean {
  if (!dah?.next) return false;
  const t = Date.parse(`${dah.next}T09:01:00Z`);
  return Number.isFinite(t) && now >= t;
}

/** Points and navaids whose ident starts with the query (exact matches first), at most `max`. */
export function findNav(m: Pick<Merged, 'points' | 'navaids'>, q: string, max = 8): Array<{ id: string; label: string; lat: number; lon: number }> {
  const s = q.trim().toUpperCase();
  if (!s) return [];
  const out: Array<{ id: string; label: string; lat: number; lon: number; exact: boolean }> = [];
  for (const n of m.navaids) {
    const id = n.id ?? n.name.toUpperCase();
    if (id.startsWith(s) || n.name.toUpperCase().startsWith(s)) out.push({ id, label: `${n.id ?? ''} ${n.name} ${n.type}`.trim(), lat: n.lat, lon: n.lon, exact: id === s });
  }
  for (const p of m.points) if (p.id.startsWith(s)) out.push({ id: p.id, label: p.id, lat: p.lat, lon: p.lon, exact: p.id === s });
  out.sort((a, b) => Number(b.exact) - Number(a.exact) || a.id.localeCompare(b.id));
  return out.slice(0, max).map(({ exact: _e, ...x }) => x);
}

/** 45.5 → N45°30'00.0"  (hover text) */
export function dmsText(v: number, latitude: boolean): string {
  const h = latitude ? (v < 0 ? 'S' : 'N') : (v < 0 ? 'W' : 'E');
  const a = Math.abs(v);
  let d = Math.floor(a), m = Math.floor((a - d) * 60), s = Math.round(((a - d) * 60 - m) * 600) / 10;
  if (s >= 60) { s = 0; m++; }
  if (m >= 60) { m = 0; d++; }
  return `${h}${String(d).padStart(latitude ? 2 : 3, '0')}°${String(m).padStart(2, '0')}'${s.toFixed(1).padStart(4, '0')}"`;
}
