// Finds every KML document in what the user adds to the map: a .kml file, a .kmz (which may hold several
// .kml files), a .zip archive holding .kml / .kmz / further .zip files (any folder depth), or a dropped folder.
// Pure (no DOM): parsing to GeoJSON happens in the map view.
import JSZip from 'jszip';

export interface KmlPart { path: string; text: string }
export interface Extracted { parts: KmlPart[]; skipped: string[] }

const KML = /\.kml$/i, KMZ = /\.kmz$/i, ZIP = /\.zip$/i;
/** macOS resource forks and hidden files that archivers add */
const JUNK = /(^|\/)(__MACOSX\/|\._|\.DS_Store$)/;
const MAX_DEPTH = 4;

const isZipBytes = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7);
const looksLikeKml = (s: string) => /<kml[\s>]/i.test(s.slice(0, 4000));

async function fromZip(zip: JSZip, prefix: string, depth: number, out: Extracted): Promise<void> {
  const entries = Object.values(zip.files).filter(e => !e.dir && !JUNK.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (KML.test(e.name)) out.parts.push({ path: prefix + e.name, text: await e.async('string') });
    else if (KMZ.test(e.name) || ZIP.test(e.name)) {
      if (depth >= MAX_DEPTH) { out.skipped.push(`${prefix}${e.name} (nested too deep)`); continue; }
      try { await fromZip(await JSZip.loadAsync(await e.async('uint8array')), `${prefix}${e.name} › `, depth + 1, out); }
      catch { out.skipped.push(`${prefix}${e.name} (unreadable archive)`); }
    }
  }
}

/** Extract KML documents from one added file. `name` may include a folder path. */
export async function extractKml(name: string, data: Blob | ArrayBuffer | Uint8Array): Promise<Extracted> {
  const out: Extracted = { parts: [], skipped: [] };
  const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(await data.arrayBuffer());
  if (KML.test(name) || (!KMZ.test(name) && !ZIP.test(name) && !isZipBytes(bytes) && looksLikeKml(new TextDecoder().decode(bytes.slice(0, 4000))))) {
    out.parts.push({ path: name, text: new TextDecoder().decode(bytes) });
    return out;
  }
  if (KMZ.test(name) || ZIP.test(name) || isZipBytes(bytes)) {
    try { await fromZip(await JSZip.loadAsync(bytes), KMZ.test(name) ? '' : `${name} › `, 0, out); }
    catch { out.skipped.push(`${name} (unreadable archive)`); return out; }
    if (KMZ.test(name)) out.parts.forEach(p => (p.path = out.parts.length === 1 ? name : `${name} › ${p.path}`));
    if (!out.parts.length) out.skipped.push(`${name} (no KML inside)`);
    return out;
  }
  out.skipped.push(`${name} (not KML, KMZ or ZIP)`);
  return out;
}

// ---------------------------------------------------------------- grouping by FIR

export const CA_FIRS = [
  { code: 'CZVR', name: 'Vancouver', re: /\bVANCOUVER\b/ },
  { code: 'CZEG', name: 'Edmonton', re: /\bEDMONTON\b/ },
  { code: 'CZWG', name: 'Winnipeg', re: /\bWINNIPEG\b/ },
  { code: 'CZYZ', name: 'Toronto', re: /\bTORONTO\b/ },
  { code: 'CZUL', name: 'Montréal', re: /\bMONTR[EÉ]AL\b/ },
  { code: 'CZQM', name: 'Moncton', re: /\bMONCTON\b/ },
  { code: 'CZQX', name: 'Gander', re: /\bGANDER\b/ },
] as const;
export type FirCode = (typeof CA_FIRS)[number]['code'] | 'OTHER';

const strip = (s: string) => s.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
/** A FIR named in a file, folder or feature name: the ICAO code anywhere ("CZYZ_sectors"), or — for files and
 *  folders only — the FIR's city name ("Toronto FIR", "Montréal sectors"). */
export function firFromName(name: string, allowCity: boolean): FirCode | null {
  const u = strip(name);
  for (const f of CA_FIRS) if (new RegExp(`(^|[^A-Z])${f.code}([^A-Z]|$)`).test(u)) return f.code;
  if (allowCity) for (const f of CA_FIRS) if (f.re.test(u)) return f.code;
  return null;
}

type Ring = number[][];
export interface FirPoly { code: FirCode; polys: Ring[][] } // polygons → rings → [lon, lat]

function inRing(pt: number[], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const inPolygon = (pt: number[], rings: Ring[]) => rings.length > 0 && inRing(pt, rings[0]) && !rings.slice(1).some(h => inRing(pt, h));

/** One representative point for a GeoJSON geometry (vertex mean — good enough to pick a FIR). */
export function repPoint(g: { type: string; coordinates?: unknown; geometries?: unknown[] } | null | undefined): number[] | null {
  if (!g) return null;
  const pts: number[][] = [];
  const walk = (c: unknown) => {
    if (Array.isArray(c) && typeof c[0] === 'number') pts.push(c as number[]);
    else if (Array.isArray(c)) c.forEach(walk);
  };
  if (g.type === 'GeometryCollection') (g.geometries ?? []).forEach(x => { const p = repPoint(x as never); if (p) pts.push(p); });
  else walk(g.coordinates);
  if (!pts.length) return null;
  return [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
}

/** A point well inside a (multi)polygon for a label: centroid of the largest ring, or its vertex mean when the
 *  centroid falls outside (concave shapes). Returns [lon, lat]. */
export function labelPoint(g: { type: string; coordinates?: unknown } | null | undefined): number[] | null {
  if (!g) return null;
  const polys: Ring[][] = g.type === 'Polygon' ? [g.coordinates as Ring[]] : g.type === 'MultiPolygon' ? (g.coordinates as Ring[][]) : [];
  let best: { rings: Ring[]; area: number } | null = null;
  for (const rings of polys) {
    const r = rings?.[0];
    if (!r || r.length < 3) continue;
    let a = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1];
    if (!best || Math.abs(a) > best.area) best = { rings, area: Math.abs(a) };
  }
  if (!best) return repPoint(g as never);
  const r = best.rings[0];
  let cx = 0, cy = 0, a2 = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    a2 += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f;
  }
  if (!a2) return repPoint({ type: 'Polygon', coordinates: best.rings } as never);
  const c = [cx / (3 * a2), cy / (3 * a2)];
  return inPolygon(c, best.rings) ? c : repPoint({ type: 'Polygon', coordinates: best.rings } as never);
}

export function firAt(pt: number[] | null, firs: FirPoly[]): FirCode | null {
  if (!pt) return null;
  for (const f of firs) if (f.polys.some(p => inPolygon(pt, p))) return f.code;
  return null;
}

/** FAA Boundary_Airspace GeoJSON → Canadian FIR polygons (TYPE_CODE FIR only). */
export function canadianFirs(fc: { features?: Array<{ properties?: Record<string, unknown>; geometry?: { type: string; coordinates: unknown } | null }> } | null): FirPoly[] {
  const out = new Map<FirCode, Ring[][]>();
  for (const ft of fc?.features ?? []) {
    const p = ft.properties ?? {};
    if (String(p.TYPE_CODE ?? '') !== 'FIR' || !ft.geometry) continue;
    const code = firFromName(String(p.IDENT ?? ''), false) ?? firFromName(String(p.NAME ?? ''), true);
    if (!code || code === 'OTHER') continue;
    const polys = ft.geometry.type === 'Polygon' ? [ft.geometry.coordinates as Ring[]] : ft.geometry.type === 'MultiPolygon' ? (ft.geometry.coordinates as Ring[][]) : [];
    out.set(code, [...(out.get(code) ?? []), ...polys]);
  }
  return [...out.entries()].map(([code, polys]) => ({ code, polys }));
}
