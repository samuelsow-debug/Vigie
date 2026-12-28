// Personal, non-commercial adsb.fi v3 point queries and OpenSky state vectors.
import { BlobNotFoundError, head, get, put } from '@vercel/blob';
import { openSkyTraffic, resetOpenSky, OpenSkyUnavailable } from './opensky';
import { cached, env } from './http';
import { distNm } from '../shared/navdata';
import { CANADA_BOX, type TrafficAc, type TrafficResult } from '../shared/traffic';

export const TRAFFIC_TTL_MS = 15_000;
export const MAX_AC = 1500;

export type { TrafficAc, TrafficResult } from '../shared/traffic';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const aircraftList = (j: unknown): unknown[] | null => {
  const list = j && typeof j === 'object' ? ((j as { ac?: unknown }).ac ?? (j as { aircraft?: unknown }).aircraft) : null;
  return Array.isArray(list) ? list : null;
};
export function normalizeAdsb(j: unknown, limit = MAX_AC): { ac: TrafficAc[]; total: number; truncated?: boolean } {
  const list = aircraftList(j);
  if (!list) return { ac: [], total: 0 };
  const out: TrafficAc[] = [];
  let truncated = false, vehicles = 0;
  for (const record of list) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const x = record as Record<string, unknown>;
    const lat = num(x.lat), lon = num(x.lon), h = str(x.hex);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !h) continue;
    const age = num(x.seen_pos) ?? num(x.seen);
    if (age != null && age > 60) continue;
    // emitter category C: airport vehicles and obstacles, not aircraft
    if (/^C\d$/.test(str(x.category) ?? '')) { vehicles++; continue; }
    if (out.length >= limit) { truncated = true; break; }
    const baro = x.alt_baro === 'ground' ? 'gnd' : num(x.alt_baro), geom = baro == null ? num(x.alt_geom) : null;
    const alt = baro ?? geom;
    const em = str(x.emergency);
    out.push({
      h: h.toLowerCase(), c: str(x.flight), r: str(x.r), t: str(x.t), a: alt, gs: num(x.gs), trk: num(x.track) ?? num(x.true_heading),
      vr: num(x.baro_rate) ?? num(x.geom_rate), sq: str(x.squawk), em: em && em !== 'none' ? em : null,
      lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, age, src: str(x.type) ?? 'other', ...(geom != null ? { ag: true as const } : {}),
      ...(str(x.category) === 'A7' ? { hl: true as const } : {}),
    });
  }
  return { ac: out, total: list.length - vehicles, ...(truncated ? { truncated } : {}) };
}

/** Snap a request to a shared area: centre to 0.25°, radius up to the next 25 NM (25–250). */
export function trafficArea(lat: number, lon: number, r: number) {
  const s = (v: number) => Math.round(v * 4) / 4;
  const centre = { lat: Math.max(-89.75, Math.min(89.75, s(lat))), lon: Math.max(-180, Math.min(180, s(lon))) };
  // Snapping must not cut off aircraft at the edge of the requested circle. The provider's 250 NM limit still applies.
  const padded = r + distNm(lat, lon, centre.lat, centre.lon);
  return { ...centre, r: Math.max(25, Math.min(250, Math.ceil(padded / 25) * 25)) };
}

/** Retry-After can be seconds or an HTTP date. Missing/invalid values pause for a minute, not until a guessed daily reset. */
export function rateLimitUntil(resp: Response): number {
  const now = Date.now(), value = resp.headers.get('retry-after')?.trim();
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) {
      const at = now + Math.max(1000, seconds * 1000);
      if (Number.isFinite(new Date(at).getTime())) return at;
    }
    const at = Date.parse(value);
    if (Number.isFinite(at) && at > now) return at;
  }
  return now + 60_000;
}

/** Canonical readsb bounds. West > east means the view crosses the date line. */
export function trafficBox(raw: string): string | null {
  const parts = raw.split(',');
  if (parts.length !== 4 || parts.some(p => !p.trim())) return null;
  const values = parts.map(Number);
  const [south, north, west, east] = values;
  if (!values.every(Number.isFinite) || south < -90 || north > 90 || south >= north ||
      Math.abs(west) > 180 || Math.abs(east) > 180 || west === east) return null;
  return values.join(',');
}


// Keep the set small and stable across pans so nearby users share upstream calls.
const hubs = [
  [44.5, -77], [49.25, -123], [52, -114], [49.75, -97.25],
  [45, -63.5], [47.5, -52.75], [52, -106.5],
];


export function regionalPoints(lat: number, lon: number, box: string) {
  const [south, north, west, east] = box.split(',').map(Number);
  const width = east >= west ? east - west : east + 360 - west;
  const points: { lat: number; lon: number; r: number }[] = [];
  function add(y: number, x: number) {
    if (points.length >= 8 || y < south || y > north || (x - west + 360) % 360 > width) return;
    const p = trafficArea(y, ((x + 540) % 360) - 180, 250);
    if (!points.some(q => distNm(q.lat, q.lon, p.lat, p.lon) < 220)) points.push(p);
  }
  add(lat, lon);
  for (const [y, x] of hubs) add(y, x);
  // Fill remaining slots around the visible centre, including views outside Canada.
  const mid = (south + north) / 2;
  const dx = Math.min(width / 2, 6 / Math.max(0.1, Math.cos(mid * Math.PI / 180)));
  const dy = Math.min((north - south) / 2, 5.25);
  for (const [i, j] of [[0,0], [-1,0], [1,0], [-0.5,1], [0.5,-1], [0.5,1], [-0.5,-1], [0,1], [0,-1]]) {
    add(mid + j * dy, west + width / 2 + i * dx);
  }
  return points;
}

// Quarter-degree centres fitted to Natural Earth 1:50m Canadian land and
// islands (sampled maximum distance 235 NM), plus central Hudson Bay.
// Start in the south in case a provider cooldown interrupts the sweep.
const canadaPoints = [
  [45, -82.25], [46, -75], [46.5, -63.75], [49, -55.5],
  [49.5, -71.75], [49.75, -89.75], [50.25, -81], [51.25, -114.75],
  [51.5, -123], [51.75, -98.75], [52, -107], [52.5, -68],
  [52.75, -60.75], [54, -88], [55, -127.5], [55, -75.75],
  [56.5, -116.25], [56.75, -96.75], [57.25, -66.25], [57.5, -105.5],
  [59.5, -132.5], [59.5, -87.5], [60.25, -74.5], [61, -123],
  [62.5, -111.5], [63, -135.25], [63, -98.25], [64.75, -83.75],
  [65, -67.75], [66.75, -121.75], [67.75, -133.75], [67.75, -106.5],
  [68.5, -91.75], [69.75, -75.75], [72.25, -115], [74.25, -84.5],
  [74.5, -95.75], [77.5, -109.75], [80.5, -79.5],
].map(([lat, lon]) => ({ lat, lon, r: 250 }));

// adsb.fi public v3 points, personal use only. No credentials or automatic
// retries. Coordinate the 1 request/second limit across simultaneous batches.
const fiSource = 'adsb.fi · https://adsb.fi/ · personal non-commercial use only';
let fiBusyUntil = 0;
let fiRetryUntil = 0;
// Keep just a cursor for each fixed 13-point group on this worker. No
// aircraft data or extra requests are needed to resume a slow sweep.
const canadaOffsets = new Map<number, number>();
async function reserveFiBatch(single: boolean) {
  if (Date.now() < Math.max(fiBusyUntil, fiRetryUntil)) return false;
  const duration = single ? 7000 : 45_000;
  fiBusyUntil = Date.now() + duration;
  if (!env('BLOB_STORE_ID') && !env('BLOB_READ_WRITE_TOKEN')) return true;
  // The shared store holds only the lease, never aircraft or map data.
  const path = 'vigie/traffic/fi-lease.json';
  const meta = await head(path).catch(e => {
    if (e instanceof BlobNotFoundError) return null;
    throw e;
  });
  if (meta && Date.now() - meta.uploadedAt.getTime() < 45_000) {
    const lease = await get(path, { access: 'private', useCache: false });
    if (!lease || lease.statusCode !== 200) return false;
    const { duration: previous } = await new Response(lease.stream).json();
    const until = meta.uploadedAt.getTime() + (previous === 7000 ? 7000 : 45_000);
    if (Date.now() < until) { fiBusyUntil = until; return false; }
  }
  await put(path, JSON.stringify({ duration }), { access: 'private', addRandomSuffix: false,
    ...(meta ? { ifMatch: meta.etag } : { allowOverwrite: false }) });
  return true;
}

async function fiPoints(points: typeof canadaPoints): Promise<TrafficResult[]> {
  const replies: TrafficResult[] = [];
  try {
    if (!await reserveFiBatch(points.length === 1)) return replies;
  } catch {
    // A concurrent writer may have won the shared lease. Never race it upstream.
    return replies;
  }
  const deadline = Date.now() + 35_000;
  let next = 0;
  for (const area of points) {
    const delay = next - Date.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    if (Date.now() >= deadline) break;
    try {
      const response = await fetch('https://opendata.adsb.fi/api/v3/lat/' + area.lat + '/lon/' + area.lon + '/dist/' + area.r, {
        headers: { accept: 'application/json', 'user-agent': 'Vigie personal map (vigieaero.ca)' },
        signal: AbortSignal.timeout(4500), redirect: 'error',
      });
      if (!response.ok) {
        fiRetryUntil = Math.max(rateLimitUntil(response), Date.now() + (response.status === 403 ? 900_000 : 60_000));
        throw new Error('adsb.fi HTTP ' + response.status);
      }
      const data = await response.json();
      if (!Array.isArray(data?.ac) || data.error || (data.msg && data.msg !== 'No error') ||
          !Number.isFinite(data.now) || Date.now() - data.now >= 60_000 || data.now > Date.now() + 10_000)
        throw new Error('Invalid or expired adsb.fi response');
      replies.push({ ...normalizeAdsb(data), configured: true, area, source: fiSource,
        fetchedAt: new Date(data.now).toISOString() });
    } catch (e) {
      console.warn('[traffic] adsb.fi', e instanceof Error ? e.message : 'request failed');
      replies.push({ configured: true, area, source: fiSource, fetchedAt: null, ac: [], total: 0,
        error: e instanceof Error && e.message.startsWith('adsb.fi HTTP') ? e.message : 'adsb.fi request failed' });
      if (fiRetryUntil > Date.now()) break;
    } finally {
      // Pace from completion so network jitter cannot bunch consecutive arrivals.
      next = Date.now() + 1550;
    }
  }
  return replies;
}

async function regionalTraffic(lat: number, lon: number, box: string, batch = 0): Promise<TrafficResult> {
  const canada = batch > 0;
  const points = canada ? canadaPoints.slice((batch - 1) * 13, batch * 13) : regionalPoints(lat, lon, box);
  const offset = canadaOffsets.get(batch) ?? 0;
  if (offset) points.push(...points.splice(0, offset));
  const results = await fiPoints(points);
  if (canada && results.length) {
    // A partial run without a provider cooldown hit the deadline. Start at
    // the first unvisited point next time, keeping the same cache and lease.
    if (results.length === points.length) canadaOffsets.delete(batch);
    else if (fiRetryUntil <= Date.now()) canadaOffsets.set(batch, (offset + results.length) % points.length);
  }
  const usable = results.filter(v => v.fetchedAt && !v.error && !v.stale);
  const area = { lat, lon, r: 0, box, adsbFi: true, ...(canada ? { canada, requestedRegions: canadaPoints.length } : {}), regions: usable.map(v => v.area) };
  const cooldown = Math.max(fiRetryUntil, results.length ? 0 : fiBusyUntil);
  const retryAt = cooldown > Date.now() ? new Date(cooldown).toISOString() : undefined;
  if (!usable.length) {
    return { configured: true, area, fetchedAt: null, ac: [], total: 0, retryAt,
      error: results[0]?.error ?? 'adsb.fi busy', source: fiSource };
  }
  // Overlaps may report an aircraft twice. Prefer the newest observation.
  const byHex = new Map<string, { ac: TrafficAc; at: number }>();
  const [south, north, west, east] = box.split(',').map(Number);
  for (const v of usable) {
    const fetched = Date.parse(v.fetchedAt!);
    for (const ac of v.ac) {
      if (ac.lat < south || ac.lat > north ||
          (west <= east ? ac.lon < west || ac.lon > east : ac.lon < west && ac.lon > east)) continue;
      // Each point was sampled at a different instant. The batch timestamp
      // describes its oldest area and cannot date later aircraft positions.
      const at = fetched - Math.max(0, ac.age ?? 0) * 1000;
      if (at > (byHex.get(ac.h)?.at ?? -Infinity)) byHex.set(ac.h, { ac: { ...ac, observedAt: at }, at });
    }
  }
  const remaining = usable.flatMap(v => v.quotaLeft == null ? [] : [v.quotaLeft]);
  return { ...usable[0], area, ac: Array.from(byHex.values(), v => v.ac), total: byHex.size,
    fetchedAt: new Date(Math.min(...usable.map(v => Date.parse(v.fetchedAt!)))).toISOString(),
    quotaLeft: remaining.length ? Math.min(...remaining) : null, retryAt,
    truncated: usable.some(v => v.truncated) || undefined };
}

export async function traffic(lat: number, lon: number, r: number, bounds?: string, batch = 0): Promise<TrafficResult> {
  if ([1, 2, 3].includes(batch)) {
    // One fixed, shared request regardless of the caller's map position.
    const snapshot = await cached('traffic:fi:' + batch, 55_000, () => batch === 1
      ? wideTraffic(60, -97, CANADA_BOX, true)
      : regionalTraffic(60, -97, CANADA_BOX, batch), { staleMaxMs: 0 });
    return snapshot.value;
  }
  const box = bounds && trafficBox(bounds);
  if (!box) {
    const point = trafficArea(lat, lon, r);
    const area = { ...point, adsbFi: true };
    const result = await cached('fi:local:' + [point.lat, point.lon, point.r].join(','), TRAFFIC_TTL_MS, async () => {
      const [reply] = await fiPoints([point]);
      const until = Math.max(fiRetryUntil, reply ? 0 : fiBusyUntil);
      return { ...(reply ?? { configured: true, source: fiSource, ac: [], total: 0, fetchedAt: null, error: 'adsb.fi busy' }),
        area, retryAt: until > Date.now() ? new Date(until).toISOString() : undefined };
    });
    return result.value;
  }
  const result = await cached('fi:wide:' + [lat, lon, box].join(':'), 55_000, () => wideTraffic(lat, lon, box, false));
  return result.value;
}

async function wideTraffic(lat: number, lon: number, box: string, canada: boolean): Promise<TrafficResult> {
  try {
    const result = await openSkyTraffic(lat, lon, box);
    if (canada) result.area.canada = true;
    return result;
  }
  catch (e) {
    console.warn('[traffic] OpenSky unavailable, using regional coverage', e instanceof Error ? e.message : 'request failed');
    const fallback = await regionalTraffic(lat, lon, box, canada ? 1 : 0);
    if (e instanceof OpenSkyUnavailable) {
      fallback.area.openSkyStatus = e.status;
      fallback.area.openSkyFailure = e.reason;
    }
    return fallback;
  }
}

export const _resetTraffic = () => { fiBusyUntil = fiRetryUntil = 0; canadaOffsets.clear(); resetOpenSky(); };
