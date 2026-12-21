import type { CatResult, CloudLayer, Conditions, FlightCat, Visibility } from './types';

/**
 * Flight categories per FAA AIM 7-1-7 / NWS-AWC convention (the categories are a US convention;
 * Canada has no official equivalent — they are used here as a familiar shorthand only):
 *   LIFR  ceiling < 500 ft AGL  and/or visibility < 1 SM
 *   IFR   ceiling 500 to < 1000 ft and/or visibility 1 to < 3 SM
 *   MVFR  ceiling 1000 to 3000 ft and/or visibility 3 to 5 SM (inclusive)
 *   VFR   ceiling > 3000 ft and visibility > 5 SM
 * Ceiling = lowest BKN, OVC or VV layer. FEW/SCT never form a ceiling.
 */
export const CAT_ORDER: FlightCat[] = ['VFR', 'MVFR', 'IFR', 'LIFR'];
export const worse = (a: FlightCat | null, b: FlightCat | null): FlightCat | null => {
  if (!a) return b;
  if (!b) return a;
  return CAT_ORDER.indexOf(a) >= CAT_ORDER.indexOf(b) ? a : b;
};

export function catFromCeiling(ceilingFt: number | null): FlightCat {
  if (ceilingFt == null) return 'VFR';
  if (ceilingFt < 500) return 'LIFR';
  if (ceilingFt < 1000) return 'IFR';
  if (ceilingFt <= 3000) return 'MVFR';
  return 'VFR';
}

export function catFromVis(vis: Visibility | null): FlightCat | null {
  if (!vis || vis.sm == null) return null;
  const v = vis.sm;
  // "M1/4SM" means less than 1/4: still < 1 → LIFR. "P6SM" → > 6 → VFR.
  if (v < 1 || (vis.minus && v <= 1)) return 'LIFR';
  if (v < 3) return 'IFR';
  if (v <= 5 && !(vis.plus && v >= 5)) return 'MVFR';
  return 'VFR';
}

export function ceilingOf(clouds: CloudLayer[]): number | null {
  let c: number | null = null;
  for (const l of clouds) {
    if ((l.cover === 'BKN' || l.cover === 'OVC' || l.cover === 'VV') && l.baseFt != null) {
      if (c == null || l.baseFt < c) c = l.baseFt;
    }
  }
  return c;
}

/** Index of the layer that forms the ceiling, or -1 */
export function ceilingLayerIndex(clouds: CloudLayer[]): number {
  const c = ceilingOf(clouds);
  if (c == null) return -1;
  return clouds.findIndex(l => (l.cover === 'BKN' || l.cover === 'OVC' || l.cover === 'VV') && l.baseFt === c);
}

export function categorize(cond: Pick<Conditions, 'vis' | 'ceilingFt' | 'cavok' | 'clouds'>): CatResult {
  if (cond.cavok) return { cat: 'VFR', byVis: 'VFR', byCeiling: 'VFR', drivers: [], partial: false };
  const byVis = catFromVis(cond.vis);
  const ceilingUnknown = cond.clouds.some(l => (l.cover === 'BKN' || l.cover === 'OVC' || l.cover === 'VV') && l.baseFt == null);
  // an obscured or unmeasured ceiling with no other layer is unknown, not "no ceiling"
  const byCeiling = ceilingUnknown && cond.ceilingFt == null ? null : catFromCeiling(cond.ceilingFt);
  const cat = worse(byVis, byCeiling);
  const drivers: Array<'vis' | 'ceiling'> = [];
  if (cat && cat !== 'VFR') {
    if (byVis === cat) drivers.push('vis');
    if (byCeiling === cat) drivers.push('ceiling');
  }
  return { cat, byVis, byCeiling, drivers, partial: byVis == null || ceilingUnknown };
}
