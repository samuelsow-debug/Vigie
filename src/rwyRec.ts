// Inputs of the runway recommendation (shared/rwyPick.ts) from an airport view, now or at a TAF time.
import { isActiveAt } from '../shared/notam';
import { rscCovers } from '../shared/rsc';
import { pickRunway, type EndIn, type RunwayPick } from '../shared/rwyPick';
import { prevailingAt } from '../shared/taf';
import type { Wind } from '../shared/types';
import { guessCondition, lowVisMet } from '../shared/wind';
import { condCtx, runwayEndIds, type AirportView } from './derive';

const n0 = (x: string) => x.trim().toUpperCase().replace(/^0(\d)/, '$1');

/** Every runway end with its surface, RWYCC, closure at `at` and whether it is in use. `wx`: weather to judge
 *  precipitation by (the TAF's at a forecast time); null = the METAR's. `visSm`: the visibility forecast for that
 *  time (the low-visibility clause; no RVR is forecast). */
export function endsFor(v: AirportView, at: number, wx: string[] | null, visSm: number | null = null): EndIn[] {
  if (!v.ap) return [];
  const closedAt = v.closures.filter(n => isActiveAt(n, at));
  const out: EndIn[] = [];
  for (const rw of v.ap.runways) for (const e of rw.ends) {
    const ids = runwayEndIds(v.ap, e.id);
    const now = wx == null ? condCtx(v, e.id, v.condOverride, v.limits) : null;
    const c = now ? now.g
      : v.condOverride ? { ...guessCondition(v.rsc, ids, wx!), cond: v.condOverride, manual: true }
      : { ...guessCondition(v.rsc, ids, wx!), manual: false };
    const ctx = now ? now.ctx : { lowVis: lowVisMet(v.limits.lowVis, visSm, null), trace: !c.manual && c.trace === true };
    const rep = v.rsc.find(r => ids.some(i => rscCovers(r.rwy, i)));
    const closure = closedAt.find(n => { const s = n.subjects.find(x => x.startsWith('RWY')); return s ? rscCovers(s.slice(4), e.id) : false; });
    out.push({
      id: e.id, hdgTrue: e.hdgTrue, lengthFt: rw.lengthFt, cond: c.cond, condFrom: c.manual ? 'manual' : c.from,
      codes: rep?.codes ?? '', closedBy: closure?.id ?? null, inUse: v.inUse.some(r => n0(r) === n0(e.id)), ctx,
    });
  }
  return out;
}

export function recommendNow(v: AirportView, wind: Wind | null | ((id: string) => Wind | null), at = Date.now(), wx: string[] | null = null, visSm: number | null = null): RunwayPick {
  return pickRunway(endsFor(v, at, wx, visSm), wind, v.limits);
}

export interface RecStep { at: number; wind: Wind | null; pick: RunwayPick }
/** The recommendation at each TAF change (prevailing conditions) over the next `hours`, keeping only changes of
 *  the recommended runways. The first step is the TAF at `now`. */
export function recommendTaf(v: AirportView, now: number, hours = 12): RecStep[] {
  const taf = v.taf;
  if (!taf) return [];
  const t0 = Math.max(now, Date.parse(taf.validFrom)), t1 = Math.min(now + hours * 3600_000, Date.parse(taf.validTo));
  if (t1 <= t0) return [];
  const times = [t0, ...taf.prevailing.map(s => Date.parse(s.from)).filter(x => x > t0 && x < t1)];
  const steps: RecStep[] = [];
  for (const at of times) {
    const seg = prevailingAt(taf, new Date(at));
    if (!seg) continue;
    const pick = recommendNow(v, seg.cond.wind, at, seg.cond.wx, seg.cond.vis?.sm ?? null);
    const prev = steps[steps.length - 1];
    const key = (x: RunwayPick) => x.config.map(o => o.id).join('/');
    if (prev && key(prev.pick) === key(pick)) continue;
    steps.push({ at, wind: seg.cond.wind, pick });
  }
  return steps;
}
