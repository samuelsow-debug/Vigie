// NAV CANADA sectorization (Master Sector Description, 2D) — types and helpers for the map's "ACC sectors" layer (1.41).
// The data itself is NAV CANADA internal: sealed in data/sectors.sealed.json, served behind the passcode.

/** [lon, lat] */
export type Pt = [number, number];
/** outer ring, then holes */
export type Poly = Pt[][];
export interface SectorBand { band: string | null; lo: number | null; hi: number | null; polys: Poly[] }
export interface Sector { code: string | null; name: string; effective: string | null; freq: string[]; layers: SectorBand[] }
export interface Specialty { name: string; area: Poly[]; sectors: Sector[] }
export interface SectorFir { id: string; doc: string; outline: Poly[]; specialties: Specialty[] }
export interface SectorData { title: string; volume: string; firs: SectorFir[] }

export const FIR_NAMES: Record<string, string> = {
  CZEG: 'Edmonton', CZQM: 'Moncton', CZQX: 'Gander', CZUL: 'Montréal', CZVR: 'Vancouver', CZWG: 'Winnipeg', CZYZ: 'Toronto',
};

/** Selection ids: "CZEG" (FIR outline), "CZEG|ALBERTA HIGH" (specialty), "CZEG|ALBERTA HIGH|CN CANMORE" (sector). */
export const specId = (fir: string, spec: string) => `${fir}|${spec}`;
export const sectorLabel = (s: Pick<Sector, 'code' | 'name'>) => (s.code ? `${s.code} ${s.name}` : s.name);
export const sectorId = (fir: string, spec: string, s: Pick<Sector, 'code' | 'name'>) => `${fir}|${spec}|${sectorLabel(s)}`;

/** Specialty colour: a fixed order within each FIR, so a specialty keeps its colour whatever else is shown. */
export const SPEC_COLORS = ['#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4b5563'];
export const specColor = (fir: SectorFir, spec: string) => SPEC_COLORS[Math.max(0, fir.specialties.findIndex(s => s.name === spec)) % SPEC_COLORS.length];

/** "SFC–12,999 ft", "13,000 ft–FL289", "FL290–FL600"; flight levels from 18,000 ft (Canadian standard pressure region).
 *  Flight levels are truncated, never rounded up: 28999 (below FL290) reads FL289, 21001 (above FL210) reads FL210 —
 *  the exact figures stay in the band text (e.g. 00000-28999). */
export function levelText(ft: number, sfc = 'SFC'): string {
  if (ft <= 0) return sfc;
  if (ft >= 18000) return `FL${String(Math.floor(ft / 100)).padStart(3, '0')}`;
  return `${new Intl.NumberFormat('en-CA').format(ft)} ft`;
}
export function bandText(b: Pick<SectorBand, 'lo' | 'hi' | 'band'>, sfc = 'SFC'): string {
  if (b.lo == null || b.hi == null) return b.band ?? '';
  const lo = levelText(b.lo, sfc), hi = levelText(b.hi, sfc);
  // "SFC–12,999 ft": one unit at the end when both are in feet
  if (lo.endsWith(' ft') && hi.endsWith(' ft')) return `${lo.slice(0, -3)}–${hi}`;
  return `${lo}–${hi}`;
}
/** Is the level (ft) inside the band? Bands without levels always count. The ceiling is inclusive (29000-60000). */
export const bandHas = (b: Pick<SectorBand, 'lo' | 'hi'>, ft: number | null) => ft == null || b.lo == null || b.hi == null || (ft >= b.lo && ft <= b.hi);

/** Signed area of a ring (deg²) and its centroid. */
function ringStats(r: Pt[]): { a: number; x: number; y: number } {
  let a = 0, x = 0, y = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a += f; x += (r[j][0] + r[i][0]) * f; y += (r[j][1] + r[i][1]) * f;
  }
  a /= 2;
  return a ? { a, x: x / (6 * a), y: y / (6 * a) } : { a: 0, x: r[0]?.[0] ?? 0, y: r[0]?.[1] ?? 0 };
}
export function inRing(p: Pt, r: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
/** A point inside the largest polygon for its label: the centroid, or the middle of the widest chord through it. */
export function labelPoint(polys: Poly[]): Pt | null {
  let best: { p: Poly; a: number } | null = null;
  for (const p of polys) { const a = Math.abs(ringStats(p[0]).a); if (!best || a > best.a) best = { p, a }; }
  if (!best) return null;
  const outer = best.p[0], c = ringStats(outer);
  const inside = (q: Pt) => inRing(q, outer) && !best!.p.slice(1).some(h => inRing(q, h));
  if (inside([c.x, c.y])) return [c.x, c.y];
  // widest horizontal chord at the centroid's latitude
  const xs: number[] = [];
  for (const ring of best.p) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > c.y) !== (yj > c.y)) xs.push(((xj - xi) * (c.y - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, b) => a - b);
  let mid: Pt | null = null, w = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > w) { w = xs[i + 1] - xs[i]; mid = [(xs[i] + xs[i + 1]) / 2, c.y]; }
  return mid ?? outer[0];
}

/** Everything a selection draws, given the data and an optional level (ft) filter. */
export interface DrawItem { kind: 'fir' | 'spec' | 'sector'; id: string; fir: string; spec?: string; sector?: Sector; band?: SectorBand; polys: Poly[]; color: string }
export function drawItems(d: SectorData, sel: Set<string>, levelFt: number | null): DrawItem[] {
  const out: DrawItem[] = [];
  for (const f of d.firs) {
    if (sel.has(f.id)) out.push({ kind: 'fir', id: f.id, fir: f.id, polys: f.outline, color: '#9333ea' });
    for (const s of f.specialties) {
      const color = specColor(f, s.name);
      if (sel.has(specId(f.id, s.name))) out.push({ kind: 'spec', id: specId(f.id, s.name), fir: f.id, spec: s.name, polys: s.area, color });
      for (const x of s.sectors) {
        const id = sectorId(f.id, s.name, x);
        if (!sel.has(id)) continue;
        for (const b of x.layers) if (bandHas(b, levelFt)) out.push({ kind: 'sector', id, fir: f.id, spec: s.name, sector: x, band: b, polys: b.polys, color });
      }
    }
  }
  return out;
}

/** Text search over FIR, specialty, sector code and name; returns the matching sector ids and specialty ids. */
export function searchSectors(d: SectorData, q: string): { specs: Set<string>; sectors: Set<string> } | null {
  const k = q.trim().toUpperCase();
  if (!k) return null;
  const specs = new Set<string>(), sectors = new Set<string>();
  for (const f of d.firs) for (const s of f.specialties) {
    const fs = `${f.id} ${FIR_NAMES[f.id] ?? ''} ${s.name}`.toUpperCase();
    let any = false;
    for (const x of s.sectors) {
      if (`${fs} ${sectorLabel(x)} ${x.freq.join(' ')}`.toUpperCase().includes(k)) { sectors.add(sectorId(f.id, s.name, x)); any = true; }
    }
    if (any || fs.includes(k)) specs.add(specId(f.id, s.name));
  }
  return { specs, sectors };
}
