// Runway surface condition reports (Canadian RSC NOTAM, ICAO Global Reporting Format, since 2021-08-12) → what the
// surface is: dry, wet, or the contaminant(s), third by third. Format as in NAV CANADA's examples, e.g.
//   RSC 05 3/5/3 30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/8IN DRY SNOW. 175FT WIDTH. … VALID FEB 12 1445 – FEB 12 2245.
//   RSC 06L 6/6/6 DRY, DRY, DRY.        RSC 03/21 60 PCT 1/4IN DRY SNOW.  (whole runway, no codes)
// Contaminant terms as defined in Transport Canada AC 300-019.

export type Contaminant = 'dry' | 'wet' | 'water' | 'slush' | 'drySnow' | 'wetSnow' | 'compacted' | 'frost' | 'ice' | 'wetIce' | 'sand' | 'other';
export type SurfaceClass = 'dry' | 'wet' | 'contam';

export interface RscThird {
  pct: number | null;
  depth: string | null;
  /** contaminants from the top layer down ("DRY SNOW ON TOP OF COMPACTED SNOW" → drySnow, compacted) */
  layers: Contaminant[];
  raw: string;
}

// longest phrases first
const TERMS: Array<[RegExp, Contaminant]> = [
  [/STANDING WATER/, 'water'],
  [/SLIPPERY WHEN WET/, 'wet'],
  [/COMPACTED SNOW/, 'compacted'],
  [/WET SNOW/, 'wetSnow'],
  [/DRY SNOW/, 'drySnow'],
  [/WET ICE/, 'wetIce'],
  [/SLUSH/, 'slush'],
  [/FROST/, 'frost'],
  [/\bICE\b/, 'ice'],
  [/\bWATER\b/, 'water'],
  [/\bSNOW\b/, 'drySnow'],
  [/\bWET\b/, 'wet'],
  [/\bDRY\b/, 'dry'],
  [/SAND|GRAVEL|CHEMICAL/, 'sand'],
];

/** How bad, for "worst first": roughly the RWYCC each one gets (lower = worse). */
const SEVERITY: Record<Contaminant, number> = { wetIce: 0, ice: 1, water: 2, slush: 2, wetSnow: 3, drySnow: 3, compacted: 4, frost: 5, other: 5, sand: 5, wet: 5, dry: 6 };

function layer(s: string): Contaminant {
  for (const [re, c] of TERMS) if (re.test(s)) return c;
  return 'other';
}

/** The thirds of a report's first sentence ("30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, …"). */
export function decodeThirds(desc: string): RscThird[] {
  return desc.toUpperCase().split(/\s*,\s*/).map(x => x.trim()).filter(Boolean).map(raw => {
    const pct = /(\d{1,3})\s*PCT/.exec(raw);
    const depth = /(\d+(?:\/\d+)?\s*(?:IN|MM|CM))\b/.exec(raw);
    const trace = /\bTRACE\b/.test(raw);   // a depth too thin to measure is reported as TRACE
    const words = raw.replace(/\d{1,3}\s*PCT/, '').replace(/\d+(?:\/\d+)?\s*(?:IN|MM|CM)\b/, '').replace(/\bTRACE\b/, '').trim();
    const layers = words.split(/\s+(?:ON TOP OF|OVER)\s+/).map(layer);
    return { pct: pct ? Number(pct[1]) : null, depth: depth ? depth[1].replace(/\s+/g, '').toLowerCase() : trace ? 'trace' : null, layers, raw };
  });
}

/** True when the report has contamination and all of it is of TRACE depth (some criteria give it its own crosswind limit). */
export function traceOnly(thirds: RscThird[]): boolean {
  const contam = thirds.filter(t => t.layers.some(l => l !== 'dry' && l !== 'wet'));
  return contam.length > 0 && contam.every(t => t.depth === 'trace');
}

/** Dry, wet or contaminated, from the codes (lowest third: 6 dry, 5 wet or trace contaminant, ≤4 contaminated) or,
 *  without codes, from the words. */
export function surfaceClass(codes: string, thirds: RscThird[]): SurfaceClass | null {
  const all = thirds.flatMap(t => t.layers);
  const d = (codes.match(/\d/g) ?? []).map(Number);
  if (d.length) {
    const min = Math.min(...d);
    if (min >= 6) return 'dry';
    // code 5 is a wet runway, or a thin layer (≤ 1/8 in) of slush, snow or frost: say which
    if (min === 5) return all.every(l => l === 'wet' || l === 'dry') ? 'wet' : 'contam';
    return 'contam';
  }
  if (!all.length) return null;
  if (all.every(l => l === 'dry')) return 'dry';
  if (all.every(l => l === 'dry' || l === 'wet')) return 'wet';
  return 'contam';
}

export interface RscSummary {
  cls: SurfaceClass | null;
  /** distinct surfaces, worst first; layered ones as "a/b" pairs (top over bottom) */
  items: Array<{ top: Contaminant; under: Contaminant | null; depth: string | null; pct: number | null }>;
  thirds: RscThird[];
}

/** What a report says, worst surface first. */
export function summarizeRsc(r: { codes: string; desc: string }): RscSummary {
  const thirds = decodeThirds(r.desc);
  const seen = new Map<string, RscSummary['items'][number]>();
  for (const t of thirds) {
    const key = t.layers.join('>');
    const prev = seen.get(key);
    if (!prev) seen.set(key, { top: t.layers[0], under: t.layers[1] ?? null, depth: t.depth, pct: t.pct });
    else {
      // keep the deepest depth and the largest coverage
      if (t.depth && (!prev.depth || depthMm(t.depth) > depthMm(prev.depth))) prev.depth = t.depth;
      if (t.pct != null && (prev.pct == null || t.pct > prev.pct)) prev.pct = t.pct;
    }
  }
  const items = [...seen.values()].sort((a, b) => Math.min(SEVERITY[a.top], a.under ? SEVERITY[a.under] : 9) - Math.min(SEVERITY[b.top], b.under ? SEVERITY[b.under] : 9));
  return { cls: surfaceClass(r.codes, thirds), items, thirds };
}

/** "1/8in" → 3.2, "3mm" → 3 */
export function depthMm(d: string): number {
  const m = /^(\d+)(?:\/(\d+))?(in|mm|cm)$/.exec(d.toLowerCase().replace(/\s+/g, ''));
  if (!m) return 0;
  const v = m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]);
  return m[3] === 'in' ? v * 25.4 : m[3] === 'cm' ? v * 10 : v;
}

/** "03/21" covers both ends; "06L" covers 06L. Leading zeros ignored. */
export function rscCovers(rscRwy: string, rwy: string): boolean {
  const n = (x: string) => x.trim().toUpperCase().replace(/^0(\d)/, '$1');
  return rscRwy.split('/').map(n).includes(n(rwy));
}
