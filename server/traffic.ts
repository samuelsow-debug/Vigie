// Live traffic from adsb.lol (community ADS-B / MLAT, data under ODbL 1.0).
// OpenSky for wide views. Regional ADSB.lol searches cover provider outages.
// Local endpoint: GET https://api.adsb.lol/v2/point/{lat}/{lon}/{radius} (radius 0–250 NM), key in the x-api-key header.
// The key (VIGIE_ADSB_KEY) stays on the server. Areas are snapped to a grid and cached 15 s per server instance.
// After a 429 nothing is sent until Retry-After permits it; a recent last-good snapshot remains available as stale.
// Not ATC surveillance: aircraft that do not broadcast, or that no volunteer receiver hears, are missing.
import { BlobNotFoundError, head, put } from '@vercel/blob';
import { openSkyTraffic, resetOpenSky, OpenSkyUnavailable } from './opensky';
import { cached, env, mapLimit } from './http';
import { distNm } from '../shared/navdata';
import { CANADA_BOX, TRACE_MAX, traceToTrail, type TraceResult, type TrafficAc, type TrafficResult } from '../shared/traffic';

export const ADSB_BASE = 'https://api.adsb.lol';
export const TRAFFIC_TTL_MS = 15_000;
export const MAX_AC = 1500;

export type { TrafficAc, TrafficResult } from '../shared/traffic';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const aircraftList = (j: unknown): unknown[] | null => {
  const list = j && typeof j === 'object' ? ((j as { ac?: unknown }).ac ?? (j as { aircraft?: unknown }).aircraft) : null;
  return Array.isArray(list) ? list : null;
};
const remainingQuota = (resp: Response): number | null => {
  const value = resp.headers.get('x-ratelimit-remaining'), n = Number(value);
  return value != null && value.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};

/** adsb.lol / ADSBx-v2 response → compact list (positions only; stale positions over 60 s dropped). */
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

let retryUntil = 0;
let keyRejectedUntil = 0;
class QuotaError extends Error { constructor(public until: number) { super('adsb.lol rate limit reached'); } }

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

// adsb.fi public v3 points, personal use only. No credentials, no adsb.lol
// retries. Coordinate the 1 request/second limit across simultaneous batches.
const fiSource = 'adsb.fi · https://adsb.fi/ · personal non-commercial use only';
let fiBusyUntil = 0;
let fiRetryUntil = 0;
async function reserveFiBatch() {
  if (Date.now() < Math.max(fiBusyUntil, fiRetryUntil)) return false;
  fiBusyUntil = Date.now() + 45_000;
  if (!env('BLOB_STORE_ID') && !env('BLOB_READ_WRITE_TOKEN')) return true;
  // The shared store holds only the lease, never aircraft or map data.
  const path = 'vigie/traffic/fi-lease.json';
  const meta = await head(path).catch(e => {
    if (e instanceof BlobNotFoundError) return null;
    throw e;
  });
  if (meta && Date.now() - meta.uploadedAt.getTime() < 45_000) return false;
  await put(path, '{}', { access: 'private', addRandomSuffix: false,
    ...(meta ? { ifMatch: meta.etag } : { allowOverwrite: false }) });
  return true;
}

async function fiPoints(points: typeof canadaPoints): Promise<TrafficResult[]> {
  const replies: TrafficResult[] = [];
  if (!await reserveFiBatch()) return replies;
  const deadline = Date.now() + 35_000;
  let next = 0;
  for (const area of points) {
    const delay = next - Date.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    if (Date.now() >= deadline) break;
    try {
      const response = await fetch('https://opendata.adsb.fi/api/v3/lat/' + area.lat + '/lon/' + area.lon + '/dist/250', {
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
        error: fiRetryUntil ? 'adsb.fi temporarily unavailable' : 'adsb.fi request failed' });
      if (fiRetryUntil > Date.now()) break;
    } finally {
      // Pace from completion so network jitter cannot bunch consecutive arrivals.
      next = Date.now() + 1550;
    }
  }
  return replies;
}

async function regionalTraffic(lat: number, lon: number, box: string, batch = 0, personal = false): Promise<TrafficResult> {
  const canada = batch > 0;
  const points = canada ? canadaPoints.slice((batch - 1) * 13, batch * 13) : regionalPoints(lat, lon, box);
  const deadline = Date.now() + (canada ? 16_000 : 4000);
  // Pace starts even when responses are fast. A burst trips the public
  // provider's short-term limiter well before the daily budget runs out.
  let nextStart = Date.now();
  const replies = personal ? await fiPoints(points) : await mapLimit(points, 3, async p => {
    if (canada && retryUntil <= Date.now()) {
      const wait = Math.max(0, nextStart - Date.now());
      nextStart = Date.now() + wait + 450;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    }
    if (Date.now() > deadline || retryUntil > Date.now()) return null;
    return requestTraffic(p.lat, p.lon, p.r, true);
  });
  const results = replies.filter((v): v is TrafficResult => v != null);
  const usable = results.filter(v => v.fetchedAt && !v.error && !v.stale);
  const area = { lat, lon, r: 0, box, ...(personal ? { adsbFi: true } : {}), ...(canada ? { canada, requestedRegions: canadaPoints.length } : {}), regions: usable.map(v => v.area) };
  const cooldown = personal ? Math.max(fiRetryUntil, results.length ? 0 : fiBusyUntil) : retryUntil;
  const retryAt = cooldown > Date.now() ? new Date(cooldown).toISOString() : undefined;
  if (!usable.length) {
    if (personal) return { configured: true, area, fetchedAt: null, ac: [], total: 0, retryAt,
      error: results[0]?.error ?? 'adsb.fi busy', source: fiSource };
    return { configured: !!env('VIGIE_ADSB_KEY'), area, fetchedAt: null, ac: [], total: 0, retryAt,
      error: results[0]?.error ?? 'adsb.lol: no regions available', source: 'adsb.lol (ODbL 1.0)' };
  }
  // Overlaps may report an aircraft twice. Prefer the newest observation.
  const byHex = new Map<string, { ac: TrafficAc; at: number }>();
  const [south, north, west, east] = box.split(',').map(Number);
  for (const v of usable) {
    const fetched = Date.parse(v.fetchedAt!);
    for (const ac of v.ac) {
      if (ac.lat < south || ac.lat > north ||
          (west <= east ? ac.lon < west || ac.lon > east : ac.lon < west && ac.lon > east)) continue;
      const at = fetched - (ac.age ?? 0) * 1000;
      if (at > (byHex.get(ac.h)?.at ?? -Infinity)) byHex.set(ac.h, { ac: canada ? { ...ac, observedAt: at } : ac, at });
    }
  }
  const remaining = usable.flatMap(v => v.quotaLeft == null ? [] : [v.quotaLeft]);
  return { ...usable[0], area: { ...area, publicAdsb: usable.some(v => v.area.publicAdsb) || undefined }, ac: Array.from(byHex.values(), v => v.ac), total: byHex.size,
    fetchedAt: new Date(Math.min(...usable.map(v => Date.parse(v.fetchedAt!)))).toISOString(),
    quotaLeft: remaining.length ? Math.min(...remaining) : null, retryAt,
    truncated: usable.some(v => v.truncated) || undefined };
}

export async function traffic(lat: number, lon: number, r: number, bounds?: string, batch = 0, personal = false): Promise<TrafficResult> {
  if ([1, 2, 3].includes(batch)) {
    // One fixed, shared request regardless of the caller's map position.
    const snapshot = await cached((personal ? 'traffic:fi:' : 'traffic:canada:') + batch, 55_000, () => batch === 1
      ? wideTraffic(60, -97, CANADA_BOX, true, personal)
      : regionalTraffic(60, -97, CANADA_BOX, batch, personal), { staleMaxMs: 0 });
    return snapshot.value;
  }
  const box = bounds && trafficBox(bounds);
  if (!box) return requestTraffic(lat, lon, r);
  return wideTraffic(lat, lon, box, false);
}

async function wideTraffic(lat: number, lon: number, box: string, canada: boolean, personal = false): Promise<TrafficResult> {
  try {
    const result = await openSkyTraffic(lat, lon, box);
    if (canada) result.area.canada = true;
    return result;
  }
  catch (e) {
    console.warn('[traffic] OpenSky unavailable, using regional coverage', e instanceof Error ? e.message : 'request failed');
    const fallback = await regionalTraffic(lat, lon, box, canada ? 1 : 0, personal);
    if (e instanceof OpenSkyUnavailable) {
      fallback.area.openSkyStatus = e.status;
      fallback.area.openSkyFailure = e.reason;
    }
    return fallback;
  }
}

async function requestTraffic(lat: number, lon: number, r: number, regional = false): Promise<TrafficResult> {
  const key = env('VIGIE_ADSB_KEY')?.trim();
  const area = trafficArea(lat, lon, r);
  const cacheKey = `traffic:${area.lat}:${area.lon}:${area.r}`;
  const source = 'adsb.lol — community ADS-B / MLAT (ODbL 1.0); not ATC surveillance';
  try {
    const res = await cached(regional ? `regional:${cacheKey}` : cacheKey, regional ? 55_000 : TRAFFIC_TTL_MS, async () => {
      // Check inside the loader so a cooldown cannot bypass the bounded last-good cache.
      if (Date.now() < retryUntil) throw new QuotaError(retryUntil);
      const url = `${ADSB_BASE}/v2/point/${area.lat}/${area.lon}/${area.r}`;
      const t0 = Date.now();
      const signal = AbortSignal.timeout(8000);
      const get = (apiKey?: string) => fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'Vigie (personal ops dashboard)', ...(apiKey ? { 'x-api-key': apiKey } : {}) },
        signal,
      });
      let resp: Response;
      let publicAdsb = !!key && Date.now() < keyRejectedUntil;
      try {
        resp = await get(publicAdsb ? undefined : key);
        // The point API explicitly supports anonymous access. Retry a rejected
        // credential once, never a quota response or a denied public request.
        if (key && !publicAdsb && resp.status === 401) {
          keyRejectedUntil = Date.now() + 15 * 60_000;
          if (Date.now() < retryUntil) throw new QuotaError(retryUntil);
          publicAdsb = true;
          resp = await get();
        }
      } catch (e) {
        if (e instanceof QuotaError) throw e;
        throw new Error(signal.aborted ? 'adsb.lol: timeout after 8 s' : 'adsb.lol: network error');
      }
      if (resp.status === 429) {
        retryUntil = Math.max(retryUntil, rateLimitUntil(resp));
        console.log(`[traffic] adsb.lol 429 — rate limited, next try ${new Date(retryUntil).toISOString()}`);
        throw new QuotaError(retryUntil);
      }
      if (!resp.ok) throw new Error(`adsb.lol: HTTP ${resp.status}`);
      const body: unknown = await resp.json();
      // An explicit empty array is a valid clear area; a malformed/error payload must not erase the last good one.
      const status = body as { error?: unknown; msg?: unknown } | null;
      const message = str(status?.msg)?.toLowerCase();
      if (!aircraftList(body) || status?.error || (message && message !== 'no error')) throw new Error('adsb.lol: invalid aircraft response');
      // the provider dates its snapshot (ms, or s): an old one must not pass for live
      const now = num((body as { now?: unknown }).now), taken = now == null ? null : now < 1e12 ? now * 1000 : now;
      if (taken != null && (Date.now() - taken >= 60_000 || taken > Date.now() + 10_000)) throw new Error('adsb.lol: the snapshot is out of date');
      const n = normalizeAdsb(body), left = remainingQuota(resp);
      console.log(`[traffic] adsb.lol ${resp.status} ${n.ac.length}/${n.total} aircraft r=${area.r} ${Date.now() - t0} ms key=${key && !publicAdsb ? 'yes' : 'no'} left=${left ?? '?'}`);
      return { ...n, quotaLeft: left, taken, publicAdsb };
    }, { staleMaxMs: 120_000 });
    const limited = retryUntil > Date.now();
    const quota = limited ? { retryAt: new Date(retryUntil).toISOString() } : {};
    // Provider data can already be almost a minute old on receipt.
    const at = Math.min(res.fetchedAt, res.value.taken ?? res.fetchedAt);
    if (Date.now() - at >= 120_000) return { configured: Boolean(key), fetchedAt: null, area, ac: [], total: 0, error: res.error ?? 'adsb.lol: the snapshot is out of date', source, ...quota };
    return { configured: Boolean(key), fetchedAt: new Date(at).toISOString(), area: res.value.publicAdsb ? { ...area, publicAdsb: true } : area, ac: res.value.ac, total: res.value.total, ...(res.value.truncated ? { truncated: true } : {}), quotaLeft: res.value.quotaLeft, stale: res.stale || limited || undefined, error: res.error, source, ...quota };
  } catch (e) {
    if (e instanceof QuotaError) return { configured: Boolean(key), fetchedAt: null, area, ac: [], total: 0, retryAt: new Date(e.until).toISOString(), source };
    return { configured: Boolean(key), fetchedAt: null, area, ac: [], total: 0, error: e instanceof Error ? e.message : String(e), source };
  }
}

// ---------------------------------------------------------------- past trails at opening (1.46.1)
// Documented endpoint: GET https://api.adsb.lol/1/trace/recent/{hex} — the current part of one aircraft's trace
// (readsb format), 404 when there is none; 1 request of the daily quota each (checked live 2026-12-06: a 7-minute,
// 92-point trace for an arrival at CYYZ). Each answer is shared for 2 minutes, at most 25 aircraft per call, and at
// most 60 upstream trace requests a minute per server instance, so a busy map cannot drain the quota.
export const TRACE_TTL_MS = 120_000;
export const TRACE_PER_MIN = 60;
let traceCalls: number[] = [];

export async function traces(hexes: string[]): Promise<TraceResult> {
  const key = env('VIGIE_ADSB_KEY');
  const source = 'adsb.lol recent traces (ODbL 1.0); not ATC surveillance';
  const list = [...new Set(hexes.map(h => h.toLowerCase()).filter(h => /^[0-9a-f]{6}$/.test(h)))].slice(0, TRACE_MAX);
  const base: TraceResult = { configured: Boolean(key), traces: [], none: [], asked: 0, skipped: [], source };
  if (Date.now() < retryUntil) return { ...base, retryAt: new Date(retryUntil).toISOString() };
  let left: number | null = null, quota = false, err: string | undefined;
  const results = await mapLimit(list, 5, async h => {
    if (quota) return null;
    try {
      const r = await cached(`trace:${h}`, TRACE_TTL_MS, async () => {
        const now = Date.now();
        if (now < retryUntil) throw new QuotaError(retryUntil);
        traceCalls = traceCalls.filter(t => now - t < 60_000);
        if (traceCalls.length >= TRACE_PER_MIN) throw new SkipError();
        traceCalls.push(now);
        let resp: Response;
        try {
          resp = await fetch(`${ADSB_BASE}/1/trace/recent/${h}`, { headers: { accept: 'application/json', 'user-agent': 'Vigie (personal ops dashboard)', ...(key ? { 'x-api-key': key } : {}) }, signal: AbortSignal.timeout(8000) });
        } catch (e) { throw new Error(e instanceof Error && e.name === 'TimeoutError' ? 'adsb.lol: timeout after 8 s' : `adsb.lol: ${e instanceof Error ? e.message : String(e)}`); }
        const l = remainingQuota(resp);
        if (l != null) left = left == null ? l : Math.min(left, l);
        if (resp.status === 429) {
          retryUntil = Math.max(retryUntil, rateLimitUntil(resp));
          console.log(`[trace] adsb.lol 429 — rate limited, next try ${new Date(retryUntil).toISOString()}`);
          throw new QuotaError(retryUntil);
        }
        if (resp.status === 404) return { pts: null as Array<[number, number, number]> | null, upstream: true };
        if (!resp.ok) throw new Error(`adsb.lol: HTTP ${resp.status}`);
        const pts = traceToTrail(await resp.json(), Date.now()).map(p => [p.t, p.lat, p.lon] as [number, number, number]);
        return { pts, upstream: true };
      }, { staleMaxMs: 0 });
      return { h, pts: r.value.pts, fresh: !r.cached };
    } catch (e) {
      if (e instanceof QuotaError) { quota = true; return null; }
      if (e instanceof SkipError) return { h, skip: true as const };
      err = e instanceof Error ? e.message : String(e);
      return null;
    }
  });
  const out: TraceResult = { ...base };
  for (const r of results) {
    if (!r) continue;
    if ('skip' in r) { out.skipped.push(r.h); continue; }
    if (r.fresh) out.asked++;
    if (r.pts && r.pts.length >= 2) out.traces.push({ h: r.h, pts: r.pts }); else out.none.push(r.h);
  }
  if (left != null) out.quotaLeft = left;
  if (quota || retryUntil > Date.now()) out.retryAt = new Date(retryUntil).toISOString();
  if (err) out.error = err;
  console.log(`[trace] ${list.length} asked, ${out.asked} upstream, ${out.traces.length} trails, ${out.none.length} none, ${out.skipped.length} skipped key=${key ? 'yes' : 'no'} left=${left ?? '?'}${err ? ` error=${err}` : ''}`);
  return out;
}
class SkipError extends Error { constructor() { super('per-minute guard'); } }

/** for tests */
export const _resetTraffic = () => { fiBusyUntil = fiRetryUntil = 0; retryUntil = 0; keyRejectedUntil = 0; resetOpenSky(); traceCalls = []; };
