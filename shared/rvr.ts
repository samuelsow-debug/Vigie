// Runway visual range from METAR groups (R06L/1200FT/D, R24R/P6000FT, R06L/2600V4500FT/U, R33/M0600FT, R27/0550N),
// written in plain language and placed against the Canadian bands (TP 1490; AC 302-006):
//   CAT I needs RVR 2,600 ft (800 m) or more → below it is the reduced-visibility range (RVOP, 2,600 down to 1,200 ft);
//   below 1,200 ft (350 m) is the low-visibility range (CAT II/III, LVOP).
// This is a reading of the weather only: it never says that CAT II/III or LVOP operations are in progress.

export type RvrBand = 'ok' | 'belowCat1' | 'belowCat2' | 'unknown';
export interface Rvr {
  raw: string;
  rwy: string;
  unit: 'ft' | 'm';
  /** lowest reported value (the lower bound when it varies) */
  min: number;
  /** upper bound when it varies */
  max?: number;
  /** P: more than the value; M: less than the value */
  minMod?: 'P' | 'M';
  maxMod?: 'P' | 'M';
  trend?: 'U' | 'D' | 'N';
  band: RvrBand;
}

const RE = /^R(\d{2}[LRC]?)\/([PM])?(\d{3,4})(?:V([PM])?(\d{3,4}))?(FT)?(?:\/?([UDN]))?$/;
export const CAT1_FT = 2600;
export const CAT2_FT = 1200;

const toFt = (v: number, unit: 'ft' | 'm') => (unit === 'ft' ? v : v * 3.28084);
/** Band of the lowest value: an "M" value is below what it says, a "P" value only above it. */
function bandOf(v: number, mod: 'P' | 'M' | undefined, unit: 'ft' | 'm'): RvrBand {
  const ft = toFt(v, unit);
  // metric limits as published: 800 m and 350 m
  const c1 = unit === 'ft' ? CAT1_FT : 800 * 3.28084, c2 = unit === 'ft' ? CAT2_FT : 350 * 3.28084;
  if (mod === 'P') return ft >= c1 ? 'ok' : 'unknown'; // "more than" a value under the limit says nothing either way
  const below = (lim: number) => (mod === 'M' ? ft <= lim : ft < lim);
  if (below(c2)) return 'belowCat2';
  if (below(c1)) return 'belowCat1';
  return 'ok';
}

export function parseRvr(raw: string): Rvr | null {
  const m = RE.exec(raw.trim());
  if (!m) return null;
  const unit: 'ft' | 'm' = m[6] ? 'ft' : 'm';
  const min = Number(m[3]);
  const r: Rvr = { raw, rwy: m[1], unit, min, band: bandOf(min, m[2] as 'P' | 'M' | undefined, unit) };
  if (m[2]) r.minMod = m[2] as 'P' | 'M';
  if (m[5]) { r.max = Number(m[5]); if (m[4]) r.maxMod = m[4] as 'P' | 'M'; }
  if (m[7]) r.trend = m[7] as 'U' | 'D' | 'N';
  return r;
}

/** Worst band among the given runways (all reported runways when none is named). */
export function worstBand(list: Rvr[], runways: string[] = []): { band: RvrBand; rvr: Rvr | null } {
  const pick = runways.length ? list.filter(r => runways.includes(r.rwy)) : list;
  const order: RvrBand[] = ['belowCat2', 'belowCat1', 'unknown', 'ok'];
  let best: Rvr | null = null;
  for (const r of pick) if (!best || order.indexOf(r.band) < order.indexOf(best.band) || (r.band === best.band && toFt(r.min, r.unit) < toFt(best.min, best.unit))) best = r;
  return { band: best?.band ?? 'ok', rvr: best };
}

/** An RVR in feet as metres, to the nearest 50 m (2,600 ft → 800 m and 1,200 ft → 350 m, as TP 1490 quotes them). */
export const rvrFtToM = (ft: number) => Math.round((ft * 0.3048) / 50) * 50;

/** " (350 m)" / " (800–1,350 m)" after an RVR in feet when `metres` is on; nothing for metric reports. */
export function rvrMetresAfter(r: Rvr, lang: 'en' | 'fr', metres: boolean): string {
  if (!metres || r.unit !== 'ft') return '';
  const n = (v: number) => rvrFtToM(v).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA');
  return ` (${r.max != null ? `${n(r.min)}–${n(r.max)}` : n(r.min)} m)`;
}

/** "06L 1,200 ft, falling" · "06L 1 200 pi, en baisse" · "24R more than 6,000 ft" · "06L 2,600–4,500 ft, rising";
 *  with `metres`: "06L 1,200 ft (350 m), falling" */
export function rvrText(r: Rvr, lang: 'en' | 'fr', metres = false): string {
  const n = (v: number) => v.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA');
  const unit = r.unit === 'm' ? 'm' : lang === 'fr' ? 'pi' : 'ft';
  const val = (v: number, mod?: 'P' | 'M') => (mod === 'P' ? (lang === 'fr' ? 'plus de ' : 'more than ') : mod === 'M' ? (lang === 'fr' ? 'moins de ' : 'less than ') : '') + n(v);
  const range = r.max != null ? `${val(r.min, r.minMod)}–${val(r.max, r.maxMod)}` : val(r.min, r.minMod);
  const trend = r.trend ? ({ U: lang === 'fr' ? 'en hausse' : 'rising', D: lang === 'fr' ? 'en baisse' : 'falling', N: lang === 'fr' ? 'stable' : 'steady' })[r.trend] : '';
  return `${r.rwy} ${range} ${unit}${rvrMetresAfter(r, lang, metres)}${trend ? `, ${trend}` : ''}`;
}

/** Lowest RVR reported for a runway (either end), in feet; null when none is reported for it. A "P" value (more
 *  than) counts as the value itself, an "M" value (less than) too: both are the conservative reading for a floor. */
export function rvrFtFor(groups: string[], ends: string[]): number | null {
  const n0 = (x: string) => x.trim().toUpperCase().replace(/^0(\d)/, '$1');
  const ids = ends.map(n0);
  let best: number | null = null;
  for (const g of groups) {
    const r = parseRvr(g);
    if (!r || !ids.includes(n0(r.rwy))) continue;
    const ft = r.unit === 'ft' ? r.min : Math.round(r.min * 3.28084);
    if (best == null || ft < best) best = ft;
  }
  return best;
}
