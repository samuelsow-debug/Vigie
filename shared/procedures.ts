// Instrument procedures (SIDs, STARs, approaches) and runway geometry for the map. The procedure data itself is NAV CANADA
// chart data read by the NOC: it is not in this repository in clear (see server/privateData.ts). This module only
// knows its shape and how to draw it. Display only — not for navigation.

export type LatLon = [number, number];
/** `restr`: restrictions printed on this route's own chart page (CYYZ has one page per runway group); they win over the STAR's. */
export interface StarRoute { rwys: string[]; pts: string[]; trk?: number; restr?: Record<string, string> }
export interface Star {
  id: string; name: string; code: string; chart: string;
  trans: Array<{ name: string; pts: string[] }>;
  routes: StarRoute[];
  restr: Record<string, string>;
  /** restrictions that depend on the runway direction: { '06': { DUNUP: 'B9000 S220' }, '24': {…} } */
  restrRwy?: Record<string, Record<string, string>>;
  note?: string;
}
/** One departure runway of a SID: initial heading to an altitude, the turn (or the same heading kept), then radar vectors to `vec`. */
export interface SidRwy { rwy: string; hdg?: number; to?: number; turn?: 'L' | 'R'; hdg2?: number; vec?: string; grad?: [number, number]; text?: string }
/** Route from the fix the vectors lead to, for the runways that use it (each runway's own vectors fix). */
export interface SidRoute { rwys: string[]; pts: string[] }
export interface Sid {
  id: string; name: string; code: string; chart: string;
  /** RNAV: drawn route; VECTOR: radar vectors only, nothing to draw */
  kind: 'RNAV' | 'VECTOR';
  acft?: 'jet' | 'nonjet';
  /** altitude to maintain (feet) unless ATC assigns another */
  climb?: number;
  rwys: SidRwy[];
  routes: SidRoute[];
  trans: Array<{ name: string; pts: string[] }>;
  restr: Record<string, string>;
  /** chart notes at a point (as printed) */
  ptNotes?: Record<string, string>;
}
export interface IapFix { n: string; role: 'IF' | 'FACF' | 'SD' | 'FAF'; alt: string }
export interface Iap { rwy: string; crs: number; fixes: IapFix[]; procs: Array<{ name: string; missed: string }> }
export interface AirportProcedures {
  source: string;
  /** magnetic variation used on the charts, degrees east (CYUL: −15) */
  var: number;
  wpts: Record<string, LatLon>;
  /** points whose position was computed from the charted course and distances (not printed on the chart) */
  computed: string[];
  stars: Star[];
  iaps: Iap[];
  sids?: Sid[];
}

const R_NM = 3440.065;
const rad = (d: number) => (d * Math.PI) / 180, deg = (r: number) => (r * 180) / Math.PI;

/** Point at `nm` nautical miles from `p` on true bearing `brg` (great circle). */
export function destination(p: LatLon, brg: number, nm: number): LatLon {
  const [la1, lo1, b, dr] = [rad(p[0]), rad(p[1]), rad(brg), nm / R_NM];
  const la2 = Math.asin(Math.sin(la1) * Math.cos(dr) + Math.cos(la1) * Math.sin(dr) * Math.cos(b));
  const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(la1), Math.cos(dr) - Math.sin(la1) * Math.sin(la2));
  return [deg(la2), ((deg(lo2) + 540) % 360) - 180];
}

/** Great-circle distance (NM) and initial true bearing from a to b. */
export function distBrg(a: LatLon, b: LatLon): { nm: number; brg: number } {
  const [la1, lo1, la2, lo2] = [rad(a[0]), rad(a[1]), rad(b[0]), rad(b[1])];
  const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
  const y = Math.sin(lo2 - lo1) * Math.cos(la2), x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(lo2 - lo1);
  return { nm: 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h))), brg: (deg(Math.atan2(y, x)) + 360) % 360 };
}

/** '06L' → '06'; the runway direction a route or restriction belongs to. */
export const rwyDir = (rwy: string) => rwy.replace(/[LRC]$/, '');

/**
 * Which STAR routes and approaches to show. `arr`: the arrival runways in use (from the ATIS); empty or `all` = every
 * route. A route shows when it serves one of those runways.
 */
export function selectProcedures(p: AirportProcedures, arr: string[], all: boolean): { stars: Array<{ star: Star; routes: StarRoute[] }>; iaps: Iap[] } {
  const want = (rwys: string[]) => all || !arr.length || rwys.some(r => arr.includes(r));
  return {
    stars: p.stars.map(star => ({ star, routes: star.routes.filter(r => want(r.rwys)) })).filter(s => s.routes.length),
    iaps: p.iaps.filter(i => want([i.rwy])),
  };
}

/** Key of one STAR or SID (by id) or one runway's approaches (by runway), as kept in the list of procedures the user hid. */
export const procKey = (kind: 'star' | 'iap' | 'sid', icao: string, id: string) => `${kind}:${icao}:${id}`;

export type SidAcft = 'all' | 'jet' | 'nonjet';
/**
 * Which SIDs and routes to draw. `dep`: the departure runways in use; empty or `all` = every runway. Vector SIDs have
 * no route and are never drawn. `acft` keeps the jet or non-jet SIDs only; `off` the SIDs the user unticked.
 */
export function selectSids(p: AirportProcedures, icao: string, dep: string[], all: boolean, acft: SidAcft = 'all', off: readonly string[] = []): Array<{ sid: Sid; routes: SidRoute[] }> {
  const want = (rwys: string[]) => all || !dep.length || rwys.some(r => dep.includes(r));
  const hidden = new Set(off);
  return (p.sids ?? [])
    .filter(s => s.kind === 'RNAV' && (acft === 'all' || !s.acft || s.acft === acft) && !hidden.has(procKey('sid', icao, s.id)))
    .map(sid => ({ sid, routes: sid.routes.filter(r => want(r.rwys)) }))
    .filter(s => s.routes.length);
}

/**
 * Initial climb from the departure end of a runway, as two short legs: the take-off heading for `d1` NM, then the
 * heading after the turn (or the same heading) for `d2` NM. Schematic: the chart gives altitudes, not distances.
 */
export function initialClimb(depEnd: LatLon, r: SidRwy, variation: number, d1 = 1.5, d2 = 3): LatLon[] {
  if (r.hdg == null) return [];
  const a = destination(depEnd, (r.hdg + variation + 360) % 360, d1);
  return [depEnd, a, destination(a, ((r.hdg2 ?? r.hdg) + variation + 360) % 360, d2)];
}

/** Drops the procedures the user unticked (`off`: keys from procKey). */
export function withoutHidden(sel: ReturnType<typeof selectProcedures>, icao: string, off: readonly string[]): ReturnType<typeof selectProcedures> {
  if (!off.length) return sel;
  const hidden = new Set(off);
  return {
    stars: sel.stars.filter(s => !hidden.has(procKey('star', icao, s.star.id))),
    iaps: sel.iaps.filter(i => !hidden.has(procKey('iap', icao, i.rwy))),
  };
}

/** "ILS RWY 06L" → "ILS"; "RNAV (GNSS) Z RWY 06L" → "RNAV (GNSS) Z": the approach names without the runway. */
export const approachShortName = (name: string) => name.replace(/\s+RWY\s+\S+.*$/i, '').trim() || name;

/** Restrictions at a point for a STAR route: the route's own first, then the runway direction's, then the STAR's. */
export function restrictionAt(star: Star, pt: string, route?: StarRoute): string | undefined {
  const dir = route ? rwyDir(route.rwys[0]) : undefined;
  return route?.restr?.[pt] ?? (dir && star.restrRwy?.[dir]?.[pt]) ?? star.restr[pt];
}

/**
 * 'A11000' at or above · 'B9000' at or below · '@11000' at · 'B4000 A3000' window · 'S210' max speed · 'S=210' speed to fly
 * (the chart's figure ruled above and below) · 'GP1520' glidepath
 * altitude · flight levels 'BFL250'. Returned as short words in the app language.
 */
export function restrictionText(code: string, lang: 'en' | 'fr'): string {
  const fmt = (v: string) => (v.startsWith('FL') ? v : Number(v).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA'));
  const parts = code.split(/\s+/).filter(Boolean).map(tok => {
    const m = /^(A|B|@|S=|S|GP)(FL\d{2,3}|\d+)$/.exec(tok);
    if (!m) return tok;
    const [, k, v] = m;
    if (k === 'S') return `max ${v} kt`;
    if (k === 'S=') return lang === 'fr' ? `à ${v} kt` : `at ${v} kt`;
    if (k === 'GP') return lang === 'fr' ? `alignement de descente ${fmt(v)}` : `glidepath ${fmt(v)}`;
    if (k === '@') return lang === 'fr' ? `à ${fmt(v)}` : `at ${fmt(v)}`;
    return `${k === 'A' ? '≥' : '≤'} ${fmt(v)}`;
  });
  return parts.join(' · ');
}

/** Open end of a STAR route ("Trk 057°, expect vectors"): a short line along the charted magnetic track. */
export function trackEnd(from: LatLon, trkMag: number, variation: number, nm = 6): LatLon {
  return destination(from, (trkMag + variation + 360) % 360, nm);
}

/** Extended centreline of a runway end: from the threshold, away from the runway, `nm` long, with a tick each NM. */
export function centreline(thr: LatLon, landingHdgTrue: number, nm: number): { line: [LatLon, LatLon]; ticks: Array<[LatLon, LatLon]> } {
  const out = (landingHdgTrue + 180) % 360;
  const ticks: Array<[LatLon, LatLon]> = [];
  for (let i = 1; i <= nm; i++) {
    const c = destination(thr, out, i);
    const half = i % 5 === 0 ? 0.35 : 0.18;
    ticks.push([destination(c, (out + 90) % 360, half), destination(c, (out + 270) % 360, half)]);
  }
  return { line: [thr, destination(thr, out, nm)], ticks };
}
