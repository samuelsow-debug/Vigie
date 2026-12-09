// Weather discussion by Claude: pure helpers for the sources it reads (NAV CANADA GFA frame lists, SIGMET areas near the
// airport, upper winds) and for the period the user chose. The server gathers the data; Claude writes the discussion.

const H = 3600_000;

// ---------------------------------------------------------------- GFA (NAV CANADA Graphic Area Forecast, via CFPS)

export interface GfaFrame { sv: string; ev: string; image: number }
export interface GfaSet { product: string; region: string; issued: string; frames: GfaFrame[] }

/** CFPS times carry no zone; they are UTC. */
export const cfpsUtc = (s: unknown): string => {
  const t = String(s ?? '');
  if (!t) return '';
  return /[zZ]$|[+-]\d\d:?\d\d$/.test(t) ? new Date(Date.parse(t)).toISOString() : new Date(Date.parse(`${t}Z`)).toISOString();
};

/** The CFPS image item's text (JSON) → the current issue (latest frame list), with the newest image of each frame
 *  (an amended chart is added to its frame with a later "created" time). */
export function parseGfa(text: string): GfaSet | null {
  let p: { sub_product?: string; geography?: string; frame_lists?: Array<{ sv?: string; frames?: Array<{ sv?: string; ev?: string; images?: Array<{ id?: number; created?: string }> }> }> };
  try { p = JSON.parse(text); } catch { return null; }
  const lists = Array.isArray(p?.frame_lists) ? p.frame_lists.filter(l => l && l.sv) : [];
  if (!lists.length) return null;
  const fl = [...lists].sort((a, b) => String(a.sv).localeCompare(String(b.sv)))[lists.length - 1];
  const frames: GfaFrame[] = [];
  for (const f of fl.frames ?? []) {
    const img = [...(f.images ?? [])].filter(i => typeof i.id === 'number').sort((a, b) => String(a.created ?? '').localeCompare(String(b.created ?? ''))).pop();
    if (img && f.sv && f.ev) frames.push({ sv: cfpsUtc(f.sv), ev: cfpsUtc(f.ev), image: img.id! });
  }
  frames.sort((a, b) => a.sv.localeCompare(b.sv));
  return frames.length ? { product: String(p.sub_product ?? ''), region: String(p.geography ?? ''), issued: cfpsUtc(fl.sv), frames } : null;
}

/** The GFA frames that bear on [from, to): those whose interval overlaps it, plus the next chart after the end
 *  (within 6 h) so the period is bracketed. */
export function framesFor(set: GfaSet, from: number, to: number): GfaFrame[] {
  const inP = set.frames.filter(f => Date.parse(f.sv) < to && Date.parse(f.ev) > from);
  const next = set.frames.find(f => Date.parse(f.sv) >= to && Date.parse(f.sv) < to + 6 * H);
  return next && !inP.includes(next) ? [...inP, next] : inP;
}

// ---------------------------------------------------------------- SIGMET / AIRMET areas near the airport

export interface LatLon { lat: number; lon: number }

/** Distance in NM from the airport to an area (0 inside), a line or a point: flat-earth around the airport,
 *  good enough to decide whether an area is "near" (tens to hundreds of NM). */
export function nmToArea(at: LatLon, coords: LatLon[], area?: boolean): number {
  const k = Math.cos((at.lat * Math.PI) / 180);
  const pts = coords.filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lon)).map(c => ({ x: (c.lon - at.lon) * k * 60, y: (c.lat - at.lat) * 60 }));
  if (!pts.length) return Infinity;
  if (pts.length === 1) return Math.hypot(pts[0].x, pts[0].y);
  const ring = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1;
  const closed = pts.length >= 3 && (area ?? ring);
  if (closed && !ring) pts.push(pts[0]);
  if (closed) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.y > 0) !== (b.y > 0) && 0 < ((b.x - a.x) * (0 - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    if (inside) return 0;
  }
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
  }
  return best;
}

export interface AreaWarning { raw: string; from: number; to: number; coords: LatLon[]; area?: boolean }
/** Warnings valid at some time in [from, to) whose area is within `nm` of the airport, nearest first. */
export function warningsNear(list: AreaWarning[], at: LatLon, from: number, to: number, nm = 100): Array<AreaWarning & { nm: number }> {
  return list
    .filter(w => w.from < to && w.to > from)
    .map(w => ({ ...w, nm: nmToArea(at, w.coords, w.area) }))
    .filter(w => w.nm <= nm)
    .sort((a, b) => a.nm - b.nm);
}

// ---------------------------------------------------------------- stations around the airport (terminal area)

/** Distance (NM, great circle) and bearing (true, from `a` to `b`). */
export function rangeBearing(a: LatLon, b: LatLon): { nm: number; brg: number } {
  const r = Math.PI / 180, f1 = a.lat * r, f2 = b.lat * r, dl = (b.lon - a.lon) * r;
  const d = 2 * Math.asin(Math.sqrt(Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin(dl / 2) ** 2));
  const y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return { nm: (d * 180 * 60) / Math.PI, brg: ((Math.atan2(y, x) / r) + 360) % 360 };
}
const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (brg: number) => POINTS[Math.round(brg / 22.5) % 16];

/** The airport's bedposts (arrival fixes) sent by the browser, as lines for the discussion: "- HABBS, S/SE arrivals:
 *  38 NM SSE of the airport (43.12, -79.33)". Entries that are not a name with a position, or are further than
 *  250 NM, are dropped; 12 at most. */
export function bedpostLines(ap: LatLon, list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const NAME = /^[A-Z0-9]{2,8}$/;
  for (const b of list.slice(0, 12) as Array<Record<string, unknown>>) {
    if (!b || typeof b !== 'object') continue;
    const name = String(b.name ?? '').toUpperCase();
    const lat = Number(b.lat), lon = Number(b.lon);
    if (!NAME.test(name) || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const point = String(b.point ?? '').toUpperCase();
    const dir = String(b.dir ?? '');
    const rb = rangeBearing(ap, { lat, lon });
    if (rb.nm > 250) continue;
    out.push(`- ${name}${NAME.test(point) && point !== name ? ` (at ${point})` : ''}${/^[NSEW/]{1,5}$/.test(dir) ? `, ${dir} arrivals` : ''}: ${Math.round(rb.nm)} NM ${compass(rb.brg)} of the airport (${lat.toFixed(2)}, ${lon.toFixed(2)})`);
  }
  return out;
}

/** The other stations within `nm`, nearest first, with "12 NM ESE". */
export function around<T extends LatLon & { id: string }>(at: LatLon & { id: string }, list: T[], nm: number, max: number): Array<T & { where: string; nm: number }> {
  return list
    .filter(x => x.id !== at.id && Number.isFinite(x.lat) && Number.isFinite(x.lon))
    .map(x => { const rb = rangeBearing(at, x); return { ...x, nm: rb.nm, where: `${Math.round(rb.nm)} NM ${compass(rb.brg)}` }; })
    .filter(x => x.nm <= nm)
    .sort((a, b) => a.nm - b.nm)
    .slice(0, max);
}

// ---------------------------------------------------------------- upper winds (FB, CFPS "upperwind")

export interface UpperWind { basedOn: string | null; valid: string | null; useFrom: string | null; useTo: string | null; levels: Array<{ ft: number; dir: number | null; kt: number | null; tempC: number | null }> }

/** CFPS upper-wind item text: ["FBCN31","CWAO",issued,basedOn,valid,useFrom,useTo,…,[[ft,dir,kt,temp,…],…]]. */
export function parseUpperWind(text: string): UpperWind | null {
  let a: unknown;
  try { a = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(a)) return null;
  const rows = a.find(x => Array.isArray(x) && x.length && x.every(r => Array.isArray(r) && typeof r[0] === 'number')) as number[][] | undefined;
  if (!rows) return null;
  const iso = (x: unknown) => (typeof x === 'string' && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(Date.parse(x)).toISOString() : null);
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const levels = rows.map(r => ({ ft: r[0], dir: num(r[1]), kt: num(r[2]), tempC: num(r[3]) })).sort((x, y) => x.ft - y.ft);
  return { basedOn: iso(a[3]), valid: iso(a[4]), useFrom: iso(a[5]), useTo: iso(a[6]), levels };
}

/** "3000 ft 170°/30 kt; 6000 ft 230°/49 kt +5°C" (levels up to `maxFt`). */
export function upperWindText(u: UpperWind, maxFt = 18000): string {
  return u.levels.filter(l => l.ft <= maxFt).map(l => {
    const w = l.dir == null || l.kt == null ? 'n/a' : l.dir === 990 || l.dir === 99 ? 'light and variable' : `${String(l.dir).padStart(3, '0')}°/${l.kt} kt`;
    return `${l.ft} ft ${w}${l.tempC != null ? ` ${l.tempC > 0 ? '+' : ''}${l.tempC}°C` : ''}`;
  }).join('; ');
}

// ---------------------------------------------------------------- the period

export const PERIOD_MAX_H = 36;
/** Checks the requested period: an end after the start, at most 36 h, starting no more than 6 h ago and ending
 *  within 48 h. Returns an error message or null. */
export function periodError(from: number, to: number, now: number): string | null {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'period required (from, to)';
  if (to <= from) return 'the end of the period must be after its start';
  if (to - from > PERIOD_MAX_H * H) return `the period is limited to ${PERIOD_MAX_H} h`;
  if (from < now - 6 * H) return 'the period cannot start more than 6 h ago';
  if (to > now + 48 * H) return 'the period cannot end more than 48 h ahead';
  return null;
}

/** "1700Z–0459Z" (the end is exclusive). */
export const zSpan = (from: number, to: number) => `${hhmmZ(from)}–${hhmmZ(to - 60_000)}`;
export const hhmmZ = (ms: number) => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z';

/** The briefing section of a discussion ("## Briefing", "## Breffage") apart from the other sections, so that it can
 *  be shown on its own (also while the text streams in). */
export function splitBriefing(text: string): { briefing: string | null; rest: string } {
  const lines = text.split('\n');
  const i = lines.findIndex(l => /^##\s*(briefing|breffage)\b/i.test(l.trim()));
  if (i < 0) return { briefing: null, rest: text };
  let j = lines.findIndex((l, k) => k > i && /^##\s/.test(l.trim()));
  if (j < 0) j = lines.length;
  const briefing = lines.slice(i + 1, j).join('\n').replace(/\*\*/g, '').trim();
  return { briefing, rest: [...lines.slice(0, i), ...lines.slice(j)].join('\n').trim() };
}
