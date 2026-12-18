// Runway recommendation from the weather (1.40): which runway end suits the wind, the surface and the closures best.
// Advisory only — it knows the wind components against your limits, the RSC / surface condition, runway length and
// NOTAM closures; it does not know noise abatement, preferential runway programs, approach aids in service,
// traffic flows or the operator's and ATC's own reasons.
import { checkRunwayWind, runwayWind, type LimitCtx, type LimitSettings, type LimitStatus, type SurfaceCond, type WindCheck } from './wind';
import type { Wind } from './types';

export interface EndIn {
  id: string;
  hdgTrue: number | null;
  lengthFt: number | null;
  /** surface condition of the runway (from RSC, precipitation, or the user's choice) */
  cond: SurfaceCond;
  condFrom: 'rsc' | 'metar' | 'default' | 'manual';
  /** RWYCC of the three thirds, e.g. "5/5/3" ('' when none) */
  codes: string;
  /** NOTAM number when the runway is closed at the time considered */
  closedBy: string | null;
  inUse: boolean;
  /** low-visibility clause met, trace-depth contamination (see shared/wind.ts) */
  ctx?: LimitCtx;
}

export interface EndOption extends EndIn {
  check: WindCheck;
  /** lowest RWYCC (null when no codes) */
  rwyccMin: number | null;
  /** headwind / tailwind / crosswind used for the ranking (kt, gust included, rounded) */
  head: number | null; tail: number | null; cross: number | null;
}

export type PickBasis = 'wind' | 'light' | 'variable' | 'missing';
export interface RunwayPick {
  /** the recommended end, or null when every end is closed or has no heading: the runway in use while it stays within
   *  your limits on a surface no worse than the alternative, otherwise the end that suits the wind and surface best */
  best: EndOption | null;
  /** the end that suits the wind and surface best, whatever is in use */
  windBest: EndOption | null;
  /** the other usable ends of the same direction (parallels within 10°): within limits or in the caution band
   *  (or no worse than the best), and not contaminated unless the best one is */
  parallels: EndOption[];
  /** the recommended direction: the best end and its parallels, by runway name (e.g. 06L, 06R) */
  config: EndOption[];
  /** ends of the same direction left out of it: closed, over a limit, or contaminated */
  parallelsOut: EndOption[];
  /** every end, best first (closed ends last) */
  options: EndOption[];
  basis: PickBasis;
  /** why the best end came first */
  why: Array<'within' | 'onlyNear' | 'allOver' | 'intoWind' | 'leastCross' | 'surface' | 'inUse' | 'longest' | 'notContam' | 'inUseWithin'>;
  /** the runways in use, when known, and whether the recommendation is one of them */
  inUseOk: boolean | null;
}

const ST: Record<LimitStatus, number> = { ok: 0, near: 1, unknown: 2, over: 3 };
const COND: Record<SurfaceCond, number> = { dry: 0, wet: 1, contam: 2 };
/** Light wind: below this (steady, no gust above it) the runway in use and the surface decide, not the direction. */
export const LIGHT_KT = 4;

const angle = (a: number, b: number) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

export function pickRunway(ends: EndIn[], wind: Wind | null | ((id: string) => Wind | null), lim: LimitSettings): RunwayPick {
  const windAt = typeof wind === 'function' ? wind : () => wind;
  const basisOf = (wind: Wind | null): PickBasis => !wind || wind.missing ? 'missing'
    : wind.variable || wind.dir == null ? 'variable'
    : wind.calm || (wind.speed < LIGHT_KT && (wind.gust ?? 0) < LIGHT_KT) ? 'light' : 'wind';
  const options: EndOption[] = ends.map(e => {
    const check = checkRunwayWind(runwayWind(windAt(e.id), e.id, e.hdgTrue), lim, e.cond, e.ctx);
    const d = (e.codes.match(/\d/g) ?? []).map(Number);
    return {
      ...e, check, rwyccMin: d.length ? Math.min(...d) : null,
      head: check.head.steady == null ? null : Math.round(Math.max(check.head.steady, check.head.gust ?? 0)),
      tail: check.tail.value, cross: check.cross.value,
    };
  });
  // When comparing independent stations, do not rank an uncovered end ahead
  // of a measured one merely because its wind is unknown.
  const usable = (o: EndOption) => !o.closedBy && o.hdgTrue != null &&
    (typeof wind !== 'function' || basisOf(windAt(o.id)) !== 'missing');
  const directional = options.some(o => usable(o) && basisOf(windAt(o.id)) === 'wind');
  const key = (o: EndOption): number[] => {
    const contam = o.cond === 'contam' ? 1 + (6 - (o.rwyccMin ?? 4)) / 10 : 0;
    const base = [usable(o) ? 0 : 1, ST[o.check.status], contam];
    const tie = [COND[o.cond], o.inUse ? 0 : 1, -(o.lengthFt ?? 0)];
    if (!directional) return [...base, ...tie];
    return [...base, (o.tail ?? 0) > 0 ? 1 : 0, o.cross ?? 99, -(o.head ?? 0), ...tie];
  };
  const cmp = (a: EndOption, b: EndOption) => { const ka = key(a), kb = key(b); for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]; return a.id.localeCompare(b.id); };
  options.sort(cmp);
  const windBest = options.find(usable) ?? null;
  // keep the runway in use while it is within your limits (not in the caution band) and its surface is no worse
  // than the alternative's (contaminated against clean): no change of configuration for a better-aligned runway alone
  const cur = options.find(o => o.inUse && usable(o)) ?? null;
  const stay = Boolean(cur && windBest && cur !== windBest && cur.check.status === 'ok' && (cur.cond !== 'contam' || windBest.cond === 'contam'));
  const best = stay ? cur : windBest;
  const basis = basisOf(best ? windAt(best.id) : typeof wind === 'function' ? null : wind);
  const why: RunwayPick['why'] = [];
  let parallels: EndOption[] = [];
  if (best && stay) {
    why.push('inUseWithin');
  } else if (best) {
    const others = options.filter(o => o !== best && usable(o));
    why.push(best.check.status === 'ok' ? 'within' : best.check.status === 'near' ? 'onlyNear' : best.check.status === 'over' ? 'allOver' : 'within');
    if (best.cond !== 'contam' && others.some(o => o.cond === 'contam' && ST[o.check.status] <= ST[best.check.status])) why.push('notContam');
    if (basis === 'wind') {
      if ((best.tail ?? 0) === 0 && (best.head ?? 0) > 0) why.push('intoWind');
      if (others.some(o => (o.cross ?? 99) > (best.cross ?? 0) && o.check.status === best.check.status)) why.push('leastCross');
    } else {
      if (best.inUse && others.some(o => !o.inUse)) why.push('inUse');
      else if (others.some(o => COND[o.cond] > COND[best.cond])) why.push('surface');
      else if (others.some(o => (o.lengthFt ?? 0) < (best.lengthFt ?? 0))) why.push('longest');
    }
  }
  // the whole direction, not one end: every parallel that can be used as well as the best one
  let parallelsOut: EndOption[] = [];
  if (best) {
    const sameDir = options.filter(o => o !== best && o.hdgTrue != null && best.hdgTrue != null && angle(o.hdgTrue, best.hdgTrue) <= 10);
    const okRank = Math.max(ST[best.check.status], ST.near);
    const fits = (o: EndOption) => usable(o) && ST[o.check.status] <= okRank && (o.cond !== 'contam' || best.cond === 'contam');
    parallels = sameDir.filter(fits);
    parallelsOut = sameDir.filter(o => !fits(o));
  }
  const config = best ? [best, ...parallels].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true })) : [];
  const inUseEnds = options.filter(o => o.inUse);
  const inUseOk = inUseEnds.length ? Boolean(best && config.some(p => p.inUse)) : null;
  return { best, windBest, parallels, config, parallelsOut, options, basis, why, inUseOk };
}
