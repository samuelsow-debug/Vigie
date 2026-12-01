// Pure geometry and naming for FIR / ARTCC labels written along boundaries (no Leaflet, unit-tested).
export interface EdgeLabel { x: number; y: number; angle: number }
type P = [number, number];

/** Signed shoelace area in screen coordinates (y down): > 0 means the ring runs clockwise on screen. */
export function screenArea(ring: P[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % ring.length]; a += x1 * y2 - x2 * y1; }
  return a / 2;
}

/** Point along a polyline at arc length s (binary search on the running lengths). */
function along(ring: P[], cum: number[], s: number): P {
  let lo = 1, hi = cum.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < s) lo = mid + 1; else hi = mid; }
  const i = lo, seg = cum[i] - cum[i - 1] || 1, t = Math.min(1, Math.max(0, (s - cum[i - 1]) / seg));
  return [ring[i - 1][0] + (ring[i][0] - ring[i - 1][0]) * t, ring[i - 1][1] + (ring[i][1] - ring[i - 1][1]) * t];
}

/**
 * Where to write a label of `width` px along a closed ring (screen pixels): on each stretch of the boundary that is
 * on screen, at the straightest places (chord ≥ 90 % of the path over the label's length), at least `spacing` px
 * apart, offset `inset` px towards the inside, text kept upright.
 */
export function edgeLabelPositions(ring: P[], width: number, opts: { spacing?: number; inset?: number; visible?: (x: number, y: number) => boolean; max?: number } = {}): EdgeLabel[] {
  const { spacing = 520, inset = 9, visible = () => true, max = 12 } = opts;
  const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring : [...ring, ring[0]];
  if (pts.length < 3) return [];
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  const half = width / 2 + 6;
  if (total < 2 * half * 1.3) return [];
  const cw = screenArea(pts) > 0;
  // stretches of the ring that are on screen
  const step = 20, runs: Array<[number, number]> = [];
  let start: number | null = null;
  for (let s = 0; s <= total; s += step) {
    const [x, y] = along(pts, cum, s);
    if (visible(x, y)) { if (start == null) start = s; }
    else if (start != null) { runs.push([start, s - step]); start = null; }
  }
  if (start != null) runs.push([start, total]);
  const out: EdgeLabel[] = [];
  for (const [lo, hi] of runs) {
    if (hi - lo < 2 * half) continue;
    // score every candidate centre by straightness, then keep the best ones far enough apart
    const cands: Array<{ c: number; q: number; a: P; b: P }> = [];
    for (let c = lo + half; c <= hi - half; c += step) {
      const a = along(pts, cum, c - half), b = along(pts, cum, c + half);
      const q = Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * half);
      if (q >= 0.9) cands.push({ c, q, a, b });
    }
    cands.sort((x, y) => y.q - x.q || Math.abs(x.c - (lo + hi) / 2) - Math.abs(y.c - (lo + hi) / 2));
    const taken: number[] = [];
    for (const k of cands) {
      if (out.length >= max) break;
      if (taken.some(t => Math.abs(t - k.c) < spacing)) continue;
      taken.push(k.c);
      const chord = Math.hypot(k.b[0] - k.a[0], k.b[1] - k.a[1]) || 1;
      const dx = (k.b[0] - k.a[0]) / chord, dy = (k.b[1] - k.a[1]) / chord;
      const nx = cw ? -dy : dy, ny = cw ? dx : -dx; // towards the inside
      const m = along(pts, cum, k.c);
      let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (angle > 90) angle -= 180; else if (angle < -90) angle += 180;
      out.push({ x: m[0] + nx * inset, y: m[1] + ny * inset, angle: Math.round(angle * 10) / 10 });
    }
  }
  return out;
}

/** Do two rotated label boxes (centre, width, height, angle in degrees) overlap? Separating-axis test. */
export function boxesOverlap(a: { x: number; y: number; w: number; h: number; angle: number }, b: { x: number; y: number; w: number; h: number; angle: number }): boolean {
  const axes = (r: typeof a) => { const t = (r.angle * Math.PI) / 180; return [[Math.cos(t), Math.sin(t)], [-Math.sin(t), Math.cos(t)]]; };
  const corners = (r: typeof a) => { const [[ux, uy], [vx, vy]] = axes(r); const hw = r.w / 2, hh = r.h / 2; return [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([i, j]) => [r.x + ux * hw * i + vx * hh * j, r.y + uy * hw * i + vy * hh * j]); };
  const ca = corners(a), cb = corners(b);
  for (const [ax, ay] of [...axes(a), ...axes(b)]) {
    const pa = ca.map(([x, y]) => x * ax + y * ay), pb = cb.map(([x, y]) => x * ax + y * ay);
    if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false;
  }
  return true;
}

const ARTCC_ICAO: Record<string, string> = { ZAN: 'PAZA', ZHN: 'PHZH', ZSU: 'TJZS', ZUA: 'PGZU' };

/** "EDMONTON (CZEG)", "SEATTLE (KZSE)", "OAKLAND OCEANIC (KZAK)"; null for areas outside Canada and the US. */
export function boundaryLabel(props: Record<string, unknown>, kind: 'ARTCC' | 'FIR'): string | null {
  const id = String(props.IDENT ?? '').trim().toUpperCase();
  const name = String(props.NAME ?? '').replace(/\s+/g, ' ').trim().toUpperCase().replace(/\s+(FIR|ARTCC|CENTER|CENTRE)$/, '');
  if (!id || !name) return null;
  const icao = (x: string) => ARTCC_ICAO[x] ?? (/^Z[A-Z]{2}$/.test(x) ? `K${x}` : x);
  if (kind === 'ARTCC') return `${name} (${icao(id)})`;
  // FIR layer: FIR records only (the FAA data repeats several oceanic areas as CTA/OCA), Canada and the US
  if (props.TYPE_CODE !== 'FIR') return null;
  const country = String(props.COUNTRY ?? '');
  const canada = /canada/i.test(country) || /^CZ/.test(id);
  const us = /united states/i.test(country) || /^(KZ|PAZ|PHZ|Z[A-Z]{2}$)/.test(id);
  if (!canada && !us) return null;
  return `${name} (${canada ? id : icao(id)})`;
}
