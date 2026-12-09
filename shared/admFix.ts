// Corrections laid over the OpenStreetMap extract of an airport (1.58). OpenStreetMap is drawn by volunteers and can
// be behind the airport: a taxiway built since, a name that has changed. Where an airport has been checked against
// NAV CANADA's taxi chart, the differences are kept as a short list — stretches to add, to name, to remove — and laid
// over the extract in the browser, so the diagram and the map show the airport as charted. The lists themselves are
// chart readings: sealed on the server (data/admfix.sealed.json), served behind the passcode, never here in clear.
import { inRing, refsOf, type AdmData, type AdmFixed, type AdmWay } from './aerodrome';

export interface AdmFix {
  /** day of the check, YYYY-MM-DD */
  asof: string;
  /** first day of the chart cycle it was checked against, YYYY-MM-DD */
  chart?: string;
  /** stretches the source lacks: centreline as flat lon,lat pairs, width in metres */
  add?: Array<{ k: 'twy' | 'tl'; ref: string; c: number[]; w?: number }>;
  /** names to change: every stretch called `from` ('' = the ones without a name), or only what lies inside the ring
   *  `in` (flat lon,lat pairs; a stretch is cut where it crosses the ring); to '' takes the name away */
  rename?: Array<{ from: string; to: string; in?: number[] }>;
  /** pavement that is no longer there: what lies inside the ring. With a name, only the stretches of that name — and,
   *  with `bare`, the nameless ones beside them (their fillets, the holding bar across them) — and only while the source
   *  still has that name inside the ring: once OpenStreetMap has removed it, what it has drawn there since is left
   *  alone. Without a name everything inside goes, whatever the source has become: for nameless pavement only. */
  drop?: Array<{ in: number[]; ref?: string; bare?: boolean }>;
}
export type { AdmFixed };

/** NAV CANADA's charts change every 56 days: the day (YYYY-MM-DD) the cycle after the one that began on `chart`
 *  comes into force; '' when `chart` is not a day. */
export function nextChartDay(chart: string): string {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(chart) ? Date.parse(`${chart}T00:00:00Z`) : NaN;
  return Number.isFinite(t) ? new Date(t + 56 * 86400_000).toISOString().slice(0, 10) : '';
}

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Where segment a→b crosses segment c→d, as a fraction of a→b strictly between its ends; null if it does not. */
function crossAt(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number | null {
  const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy, den = rx * sy - ry * sx;
  if (!den) return null;
  const t = ((cx - ax) * sy - (cy - ay) * sx) / den, u = ((cx - ax) * ry - (cy - ay) * rx) / den;
  return t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1 ? t : null;
}

/** A line (flat lon,lat pairs) cut where it crosses the outline of a ring: its runs, each inside the ring or not. */
export function cutByRing(c: number[], ring: number[]): Array<{ inside: boolean; c: number[] }> {
  const pieces: number[][] = [];
  let cur: number[] = [c[0], c[1]];
  for (let i = 2; i + 1 < c.length; i += 2) {
    const ax = c[i - 2], ay = c[i - 1], bx = c[i], by = c[i + 1];
    const ts: number[] = [];
    for (let j = 0, k = ring.length - 2; j + 1 < ring.length; k = j, j += 2) {
      const t = crossAt(ax, ay, bx, by, ring[k], ring[k + 1], ring[j], ring[j + 1]);
      if (t != null) ts.push(t);
    }
    for (const t of ts.sort((p, q) => p - q)) {
      const x = r6(ax + t * (bx - ax)), y = r6(ay + t * (by - ay));
      cur.push(x, y);
      pieces.push(cur);
      cur = [x, y];
    }
    cur.push(bx, by);
  }
  pieces.push(cur);
  const out: Array<{ inside: boolean; c: number[] }> = [];
  for (const p of pieces) {
    if (p.length < 4) continue;
    // which side a piece is on: its longest segment's middle (a crossing can touch the outline without going through)
    let best = 0, mx = p[0], my = p[1];
    for (let i = 2; i + 1 < p.length; i += 2) {
      const L = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
      if (L > best) { best = L; mx = (p[i] + p[i - 2]) / 2; my = (p[i + 1] + p[i - 1]) / 2; }
    }
    if (!best) continue;
    const inside = inRing(mx, my, ring), last = out[out.length - 1];
    if (last && last.inside === inside) last.c.push(...p.slice(2)); else out.push({ inside, c: p });
  }
  return out;
}

const isLane = (w: AdmWay) => (w.k === 'twy' || w.k === 'tl') && !w.area && w.c.length >= 4;
const called = (w: AdmWay, name: string) => (name ? refsOf(w).includes(name.toUpperCase()) : !w.ref && !w.name);

/**
 * The extract with the corrections of its airport laid over it: pavement removed, names changed, stretches added, in
 * that order. Added stretches are marked x: 'a' and renamed ones x: 'n'; `fix` on the result says what was done
 * (dropped = the number of places where pavement was removed).
 */
export function applyAdmFix(d: AdmData, fix: AdmFix | null | undefined): AdmData {
  if (!fix || !d.ways.length) return d;
  let ways = d.ways, dropped = 0;
  for (const dr of fix.drop ?? []) {
    const ref = dr.ref;
    // aimed at a name: only while the source still has it inside the ring
    if (ref != null && !ways.some(w => isLane(w) && called(w, ref) && cutByRing(w.c, dr.in).some(p => p.inside))) continue;
    const aimed = (w: AdmWay) => ref == null || called(w, ref) || (!!dr.bare && !w.ref && !w.name);
    const next: AdmWay[] = [];
    let hit = false;
    for (const w of ways) {
      if (!isLane(w) || !aimed(w)) { next.push(w); continue; }
      const parts = cutByRing(w.c, dr.in);
      if (!parts.some(p => p.inside)) { next.push(w); continue; }
      hit = true;
      for (const p of parts) if (!p.inside) next.push({ ...w, c: p.c });
    }
    if (!hit) continue;
    // a holding position bar across pavement that is gone goes with it
    ways = ref == null || dr.bare ? next.filter(w => !(w.k === 'hold' && w.c.length >= 2 && inRing(w.c[0], w.c[1], dr.in))) : next;
    dropped++;
  }
  const named = new Set<string>();
  for (const rn of fix.rename ?? []) {
    const next: AdmWay[] = [];
    for (const w of ways) {
      if (!isLane(w) || w.x === 'n' || !called(w, rn.from)) { next.push(w); continue; }
      const parts = rn.in ? cutByRing(w.c, rn.in) : [{ inside: true, c: w.c }];
      if (!parts.some(p => p.inside)) { next.push(w); continue; }
      if (rn.to) named.add(rn.to);
      for (const p of parts) {
        if (!p.inside) { next.push({ ...w, c: p.c }); continue; }
        const { name: _gone, ...rest } = w;
        next.push({ ...rest, ref: rn.to, c: p.c, x: 'n' });
      }
    }
    ways = next;
  }
  // a stretch is added only while the source lacks that name: once OpenStreetMap has caught up, its own drawing is
  // kept and the hand-placed one is left out (a name this correction has just given does not count)
  const there = new Set(ways.filter(w => isLane(w) && w.x !== 'n').flatMap(refsOf));
  const added: string[] = [];
  for (const a of fix.add ?? []) {
    if (a.c.length < 4 || (a.ref && there.has(a.ref.toUpperCase()))) continue;
    ways = [...ways, { k: a.k, ref: a.ref, ...(a.w ? { w: a.w } : {}), c: a.c, x: 'a' }];
    if (a.ref && !added.includes(a.ref)) added.push(a.ref);
  }
  return { ...d, ways, fix: { asof: fix.asof, ...(fix.chart ? { chart: fix.chart } : {}), added: added.sort(natural), named: [...named].filter(n => !added.includes(n)).sort(natural), dropped } };
}

/** Reads the corrections sent by the server: one list per airport, anything malformed left out. */
export function parseAdmFixes(j: unknown): Record<string, AdmFix> {
  const out: Record<string, AdmFix> = {};
  if (!j || typeof j !== 'object' || Array.isArray(j)) return out;
  const pairs = (c: unknown, min: number): c is number[] => Array.isArray(c) && c.length >= min && c.length % 2 === 0 && c.every(v => typeof v === 'number' && Number.isFinite(v));
  for (const [icao, v] of Object.entries(j as Record<string, unknown>)) {
    const f = v as Partial<AdmFix> | null;
    if (!/^[A-Z0-9]{4}$/.test(icao) || !f || typeof f !== 'object' || typeof f.asof !== 'string') continue;
    out[icao] = {
      asof: f.asof, ...(typeof f.chart === 'string' ? { chart: f.chart } : {}),
      add: (Array.isArray(f.add) ? f.add : []).filter(a => a && (a.k === 'twy' || a.k === 'tl') && typeof a.ref === 'string' && pairs(a.c, 4)).map(a => ({ k: a.k, ref: a.ref.toUpperCase(), c: a.c, ...(typeof a.w === 'number' && a.w > 0 ? { w: a.w } : {}) })),
      rename: (Array.isArray(f.rename) ? f.rename : []).filter(r => r && typeof r.from === 'string' && typeof r.to === 'string' && (r.in == null || pairs(r.in, 6)) && (r.from !== '' || r.in != null)).map(r => ({ from: r.from.toUpperCase(), to: r.to.toUpperCase(), ...(r.in ? { in: r.in } : {}) })),
      drop: (Array.isArray(f.drop) ? f.drop : []).filter(x => x && pairs(x.in, 6) && (x.ref == null || typeof x.ref === 'string')).map(x => ({ in: x.in, ...(x.ref != null ? { ref: x.ref.toUpperCase() } : {}), ...(x.ref != null && x.bare === true ? { bare: true } : {}) })),
    };
  }
  return out;
}
