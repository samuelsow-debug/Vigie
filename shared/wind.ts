// Runway wind components. All directions must share one reference (TRUE here):
// METAR/TAF winds are true; runway headings come from threshold geometry (true).
// Switching the display to magnetic subtracts the same variation from both, so components are unchanged.
import { decodeThirds, rscCovers, surfaceClass, traceOnly } from './rsc';
import type { Wind } from './types';

export interface Components {
  head: number; // + headwind, − tailwind (kt)
  cross: number; // magnitude (kt)
  side: 'L' | 'R' | null; // side the wind comes FROM, relative to the runway direction
}

const norm180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
export const norm360 = (a: number) => ((a % 360) + 360) % 360;

export function components(windFromTrue: number, speed: number, runwayTrue: number): Components {
  const a = (norm180(windFromTrue - runwayTrue) * Math.PI) / 180;
  const head = speed * Math.cos(a);
  const x = speed * Math.sin(a);
  const cross = Math.abs(x);
  return { head: round1(head), cross: round1(cross), side: cross < 0.5 ? null : x > 0 ? 'R' : 'L' };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export type Uncertainty = 'none' | 'calm' | 'variable' | 'sector' | 'missing' | 'no-geometry';

export interface RunwayWind {
  runway: string;
  headingTrue: number | null;
  sustained: Components | null;
  gust: Components | null;
  uncertainty: Uncertainty;
  /** worst-case values over a variable sector (or VRB: full circle) */
  worst?: { cross: number; crossGust: number | null; tail: number; tailGust: number | null; sides: Array<'L' | 'R'> };
}

export function runwayWind(wind: Wind | null, runway: string, headingTrue: number | null): RunwayWind {
  if (headingTrue == null) return { runway, headingTrue, sustained: null, gust: null, uncertainty: 'no-geometry' };
  if (!wind || wind.missing) return { runway, headingTrue, sustained: null, gust: null, uncertainty: 'missing' };
  if (wind.calm || wind.speed === 0) {
    const z: Components = { head: 0, cross: 0, side: null };
    return { runway, headingTrue, sustained: z, gust: null, uncertainty: 'calm' };
  }
  if (wind.variable || wind.dir == null) {
    // Direction unknown: any component up to the full speed is possible.
    return {
      runway, headingTrue, sustained: null, gust: null, uncertainty: 'variable',
      worst: { cross: wind.speed, crossGust: wind.gust, tail: wind.speed, tailGust: wind.gust, sides: ['L', 'R'] },
    };
  }
  const sustained = components(wind.dir, wind.speed, headingTrue);
  const gust = wind.gust ? components(wind.dir, wind.gust, headingTrue) : null;
  if (wind.varFrom != null && wind.varTo != null) {
    let cross = 0, crossG = 0, tail = 0, tailG = 0;
    const sides = new Set<'L' | 'R'>();
    const span = norm360(wind.varTo - wind.varFrom);
    for (let d = 0; d <= span; d += 1) {
      const dir = norm360(wind.varFrom + d);
      const c = components(dir, wind.speed, headingTrue);
      cross = Math.max(cross, c.cross);
      tail = Math.max(tail, -c.head);
      if (c.side) sides.add(c.side);
      if (wind.gust) {
        const g = components(dir, wind.gust, headingTrue);
        crossG = Math.max(crossG, g.cross);
        tailG = Math.max(tailG, -g.head);
      }
    }
    return {
      runway, headingTrue, sustained, gust, uncertainty: 'sector',
      worst: { cross: round1(cross), crossGust: wind.gust ? round1(crossG) : null, tail: round1(Math.max(0, tail)), tailGust: wind.gust ? round1(Math.max(0, tailG)) : null, sides: [...sides] },
    };
  }
  return { runway, headingTrue, sustained, gust, uncertainty: 'none' };
}

/** Largest crosswind (gust if present) among a set; used for compact summaries. */
export function maxCross(rws: RunwayWind[]): RunwayWind | null {
  let best: RunwayWind | null = null;
  let bestV = -1;
  for (const r of rws) {
    const v = r.worst ? Math.max(r.worst.cross, r.worst.crossGust ?? 0) : Math.max(r.sustained?.cross ?? -1, r.gust?.cross ?? -1);
    if (v > bestV) { bestV = v; best = r; }
  }
  return best;
}

export const hasTailwind = (r: RunwayWind) =>
  (r.sustained != null && r.sustained.head <= -1) || (r.gust != null && r.gust.head <= -1) || (r.worst != null && r.worst.tail >= 1);

// ---------------------------------------------------------------- limits (runway selection tolerances)
// Crosswind limits depend on the runway surface condition; tailwind has one limit. Values are compared
// "including gusts": the larger of the steady and gust components, rounded to the knot as displayed.

export type SurfaceCond = 'dry' | 'wet' | 'contam';
export interface WindLimits {
  dry: number; wet: number; contam: number; tail: number;
  /** crosswind limit when all the contamination is of TRACE depth (absent: the contaminated limit) */
  trace?: number;
}
/** The criteria's low-visibility clause: a dry runway with ground visibility below `visSm` and RVR below `rvrFt`
 *  takes the wet limit. The thresholds come from the manual (served behind the passcode), not from this code. */
export interface LowVisRule { visSm: number; rvrFt: number | null }
/** Limits plus the caution bands (kt below the limit where values show amber; 0 = no band). */
export interface LimitSettings extends WindLimits { nearXw: number; nearTw: number; /** absent or null: no low-visibility clause for this airport */ lowVis?: LowVisRule | null }
/** What the manual's criteria add to the user's limits: the low-visibility clause of the standard charts, and the
 *  airports that have their own criteria (no low-visibility clause; possibly a limit for trace-depth contamination). */
export interface XwRules { lowVis: LowVisRule | null; own: Record<string, { trace?: number }> }
/** What is known about one runway beyond its surface condition. */
export interface LimitCtx { /** the low-visibility clause is met */ lowVis?: boolean; /** all the contamination is of TRACE depth */ trace?: boolean }
/** Which line of the criteria gave the crosswind limit: the surface condition, the low-visibility clause, or trace depth. */
export type LimitBasis = 'cond' | 'lowvis' | 'trace';
export type LimitStatus = 'unknown' | 'ok' | 'near' | 'over';
const RANK: Record<LimitStatus, number> = { unknown: 0, ok: 1, near: 2, over: 3 };
export const worseStatus = (a: LimitStatus, b: LimitStatus): LimitStatus => (RANK[a] >= RANK[b] ? a : b);

export const DEFAULT_LIMITS: LimitSettings = { dry: 25, wet: 15, contam: 10, tail: 5, nearXw: 3, nearTw: 1 };

export const crossLimit = (l: WindLimits, c: SurfaceCond) => (c === 'dry' ? l.dry : c === 'wet' ? l.wet : l.contam);

/** The crosswind limit for a runway and the line of the criteria it comes from: a dry runway in low visibility takes
 *  the wet limit; contamination of trace depth takes its own limit where the airport's criteria give one. */
export function crossLimitFor(l: LimitSettings, c: SurfaceCond, ctx?: LimitCtx): { limit: number; basis: LimitBasis } {
  if (c === 'dry' && ctx?.lowVis && l.lowVis) return { limit: Math.min(l.dry, l.wet), basis: 'lowvis' };
  if (c === 'contam' && ctx?.trace && l.trace != null) return { limit: l.trace, basis: 'trace' };
  return { limit: crossLimit(l, c), basis: 'cond' };
}

/** The low-visibility clause is met: visibility below its threshold, and no RVR at or above its own (an unreported
 *  RVR does not lift it). */
export function lowVisMet(rule: LowVisRule | null | undefined, visSm: number | null | undefined, rvrFt: number | null | undefined): boolean {
  return rule != null && visSm != null && visSm < rule.visSm && (rvrFt == null || (rule.rvrFt != null && rvrFt < rule.rvrFt));
}

/** Global limits with an airport's own values (if any) on top, and what the manual's criteria add for it. */
export function limitsFor(icao: string, base: LimitSettings, byAirport: Record<string, Partial<WindLimits>> | undefined, rules?: XwRules | null): LimitSettings {
  const o = byAirport?.[icao];
  const pick = (k: 'dry' | 'wet' | 'contam' | 'tail') => (o && typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : base[k]);
  const own = rules?.own[icao];
  const trace = o && typeof o.trace === 'number' && Number.isFinite(o.trace) ? o.trace : own?.trace;
  if (!o && !rules) return base;
  return { ...base, dry: pick('dry'), wet: pick('wet'), contam: pick('contam'), tail: pick('tail'), trace, lowVis: rules && !own ? rules.lowVis : null };
}

export interface ComponentCheck {
  /** steady and gust components (kt, ≥ 0); null when the direction is unknown */
  steady: number | null;
  gust: number | null;
  /** value compared with the limit: max(steady, gust), rounded */
  value: number | null;
  /** worst case over a variable sector or a VRB wind (gust included), rounded */
  worst: number | null;
  limit: number;
  status: LimitStatus;
  /** why the status is not plain "ok": over the limit, within the caution band, or only reachable in the variable sector / VRB */
  why: 'over' | 'band' | 'sector' | 'vrb' | null;
}

export interface WindCheck {
  runway: string;
  cond: SurfaceCond;
  head: { steady: number | null; gust: number | null };
  cross: ComponentCheck;
  tail: ComponentCheck;
  side: 'L' | 'R' | null;
  status: LimitStatus;
  /** which line of the criteria gave the crosswind limit */
  basis: LimitBasis;
}

function judge(steady: number | null, gust: number | null, worst: number | null, limit: number, band: number, vrb: boolean): ComponentCheck {
  const value = steady == null ? null : Math.round(Math.max(steady, gust ?? 0));
  const w = worst == null ? null : Math.round(worst);
  let status: LimitStatus = 'ok', why: ComponentCheck['why'] = null;
  if (value != null && value > limit) { status = 'over'; why = 'over'; }
  else if (value != null && band > 0 && value > 0 && value >= limit - band) { status = 'near'; why = 'band'; }
  if (status !== 'over' && w != null && w > limit) { status = 'near'; why = vrb ? 'vrb' : 'sector'; }
  return { steady, gust, value, worst: w, limit, status, why };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Headwind, tailwind and crosswind for one runway end, each judged against the limits for the surface condition. */
export function checkRunwayWind(rw: RunwayWind, lim: LimitSettings, cond: SurfaceCond, ctx?: LimitCtx): WindCheck {
  const { limit: xl, basis } = crossLimitFor(lim, cond, ctx);
  const unknown = (limit: number): ComponentCheck => ({ steady: null, gust: null, value: null, worst: null, limit, status: 'unknown', why: null });
  if (rw.uncertainty === 'missing' || rw.uncertainty === 'no-geometry') {
    return { runway: rw.runway, cond, head: { steady: null, gust: null }, cross: unknown(xl), tail: unknown(lim.tail), side: null, status: 'unknown', basis };
  }
  if (rw.uncertainty === 'variable') {
    const w = rw.worst!;
    const worstX = Math.max(w.cross, w.crossGust ?? 0), worstT = Math.max(w.tail, w.tailGust ?? 0);
    const cross = judge(null, null, worstX, xl, lim.nearXw, true), tail = judge(null, null, worstT, lim.tail, lim.nearTw, true);
    return { runway: rw.runway, cond, head: { steady: null, gust: null }, cross, tail, side: null, status: worseStatus(cross.status, tail.status), basis };
  }
  const s = rw.sustained!, g = rw.gust;
  const head = { steady: r1(Math.max(0, s.head)), gust: g ? r1(Math.max(0, g.head)) : null };
  const tailS = r1(Math.max(0, -s.head)), tailG = g ? r1(Math.max(0, -g.head)) : null;
  const worstX = rw.worst ? Math.max(rw.worst.cross, rw.worst.crossGust ?? 0) : null;
  const worstT = rw.worst ? Math.max(rw.worst.tail, rw.worst.tailGust ?? 0) : null;
  const cross = judge(s.cross, g?.cross ?? null, worstX, xl, lim.nearXw, false);
  const tail = judge(tailS, tailG, worstT, lim.tail, lim.nearTw, false);
  return { runway: rw.runway, cond, head, cross, tail, side: s.side ?? g?.side ?? null, status: worseStatus(cross.status, tail.status), basis };
}

// ---------------------------------------------------------------- runway surface condition
export interface CondGuess {
  cond: SurfaceCond;
  /** what decided it: an RSC report, precipitation in the METAR, or nothing reported (dry assumed) */
  from: 'rsc' | 'metar' | 'default';
  detail: string;
  /** contaminated, and the report gives TRACE depth for all of it */
  trace?: boolean;
}

const COND_RANK: Record<SurfaceCond, number> = { dry: 0, wet: 1, contam: 2 };

/** RWYCC (lowest third): 6 dry, 5 wet (or trace contaminant), 4 and below contaminated. */
export function condFromRwycc(codes: string): SurfaceCond | null {
  const d = (codes.match(/\d/g) ?? []).map(Number);
  if (!d.length) return null;
  const min = Math.min(...d);
  return min >= 6 ? 'dry' : min === 5 ? 'wet' : 'contam';
}

/**
 * Surface condition for a runway: the stricter of its RSC report (matched on either end of the runway)
 * and the present weather (any precipitation at the station suggests a wet runway). Without either, dry is assumed.
 */
export function guessCondition(rsc: Array<{ rwy: string; codes: string; desc?: string }>, runwayEnds: string[], metarWx: string[]): CondGuess {
  const report = rsc.find(r => runwayEnds.some(e => rscCovers(r.rwy, e)));
  const byRsc = report ? (report.desc != null ? surfaceClass(report.codes, decodeThirds(report.desc)) : condFromRwycc(report.codes)) : null;
  const precip = metarWx.filter(w => !/^VC/.test(w) && /(DZ|RA|SN|SG|PL|GR|GS|UP)/.test(w));
  const byWx: SurfaceCond | null = precip.length ? 'wet' : null;
  if (byRsc && (!byWx || COND_RANK[byRsc] >= COND_RANK[byWx])) {
    const trace = byRsc === 'contam' && report!.desc != null && traceOnly(decodeThirds(report!.desc));
    return { cond: byRsc, from: 'rsc', detail: `RSC ${report!.rwy} ${report!.codes}`.trim(), ...(trace ? { trace: true } : {}) };
  }
  if (byWx) return { cond: byWx, from: 'metar', detail: `METAR ${precip.join(' ')}${report ? ` · RSC ${`${report.rwy} ${report.codes}`.trim()}` : ''}` };
  return { cond: 'dry', from: 'default', detail: '' };
}
