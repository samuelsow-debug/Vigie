// Flightradar24 API (paid, credit-metered): one aircraft looked up on request, never polled.
// Documented endpoint: GET https://fr24api.flightradar24.com/api/live/flight-positions/full with callsigns= or
// registrations= and limit=1, headers Accept-Version: v1 and Authorization: Bearer <VIGIE_FR24_KEY> (FR24's own SDK).
// Credits (FR24 credit table): 8 per flight returned, 1 for an empty answer. The key stays on the server; answers are
// kept 10 minutes (empty ones 2) so reopening an aircraft costs nothing, and lookups are capped per minute.
import { env } from './http';
import { FR24_DAY_ERROR, reserveFr24, settleFr24 } from './fr24Budget';
import { FR24_AIRPORT_LIMIT, FR24_CREDITS_EMPTY, FR24_CREDITS_FULL, FR24_CREDITS_LIGHT, fr24Query, type Fr24AirportResult, type Fr24Flight, type Fr24Result } from '../shared/traffic';

export const FR24_BASE = 'https://fr24api.flightradar24.com';
export const FR24_TTL_MS = 10 * 60_000;
export const FR24_EMPTY_TTL_MS = 2 * 60_000;
/** at most this many upstream lookups per minute from one server instance (FR24's Explorer plan allows 10) */
export const FR24_PER_MIN = 8;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
let recent: number[] = [];
const memo = new Map<string, { flight: Fr24Flight | null; at: number; expires: number; other?: string | null; n?: number }>();
const inflight = new Map<string, Promise<{ flight: Fr24Flight | null; other: string | null; n: number }>>();
const describe = (f: Fr24Flight) => [f.callsign ?? f.flight ?? f.reg ?? '?', f.orig || f.dest ? `${f.orig ?? '?'}–${f.dest ?? '?'}` : ''].filter(Boolean).join(' ');
const otherError = (other: string) => `Flightradar24 answered with another flight (${other}); not shown`;

/** FR24 "full" record → the fields Vigie shows. */
export function normalizeFr24(j: unknown): Fr24Flight | null {
  const list = j && typeof j === 'object' ? (j as { data?: unknown }).data : null;
  if (!Array.isArray(list) || !list.length) return null;
  return toFlight(list[0] as Record<string, unknown>);
}

const flat = (v: string | null | undefined) => (v ?? '').toUpperCase().replace(/[\s-]/g, '');
/** Is this FR24 record the aircraft asked about? Callsign (or flight number) for a callsign query, registration
 *  for a registration query. FR24 has been seen answering with another flight, which must not be shown. */
export function matchesQuery(f: Fr24Flight, q: { callsigns?: string; registrations?: string }): boolean {
  if (q.callsigns) return flat(f.callsign) === flat(q.callsigns) || flat(f.flight) === flat(q.callsigns);
  if (q.registrations) return flat(f.reg) === flat(q.registrations);
  return false;
}

/** The records of an FR24 answer, normalised. */
export function fr24Flights(j: unknown): Fr24Flight[] {
  const list = j && typeof j === 'object' ? (j as { data?: unknown }).data : null;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>).map(toFlight) : [];
}

function toFlight(x: Record<string, unknown>): Fr24Flight {
  return {
    flight: str(x.flight), callsign: str(x.callsign), type: str(x.type), reg: str(x.reg),
    orig: str(x.orig_icao) ?? str(x.orig_iata), dest: str(x.dest_icao) ?? str(x.dest_iata),
    eta: str(x.eta), painted: str(x.painted_as), operating: str(x.operating_as), at: str(x.timestamp),
  };
}

function refusal(status: number): string {
  if (status === 401 || status === 403) return 'Flightradar24 refused the key (HTTP ' + status + ')';
  if (status === 402) return 'Flightradar24 credits used up (HTTP 402)';
  if (status === 429) return 'Flightradar24: too many requests, try again in a minute (HTTP 429)';
  return 'Flightradar24: HTTP ' + status;
}

export async function fr24Lookup(callsign: string | null, reg: string | null): Promise<Fr24Result> {
  const key = env('VIGIE_FR24_KEY');
  const base: Fr24Result = { configured: Boolean(key), found: false, flight: null, fetchedAt: null, credits: 0, cached: false, error: null };
  if (!key) return base;
  const q = fr24Query(callsign, reg);
  if (!q) return { ...base, error: 'no callsign or registration to look up' };
  const id = q.callsigns ?? q.registrations!;
  const ck = q.callsigns ? 'cs:' + id : 'reg:' + id;
  const hit = memo.get(ck);
  if (hit && hit.expires > Date.now()) {
    return { ...base, found: Boolean(hit.flight), flight: hit.flight, fetchedAt: new Date(hit.at).toISOString(), cached: true, ...(hit.other ? { error: otherError(hit.other) } : {}) };
  }
  let p = inflight.get(ck);
  const mine = !p; // only the request that asked FR24 reports the credits spent
  if (!p) {
    const now = Date.now();
    recent = recent.filter(t => now - t < 60_000);
    if (recent.length >= FR24_PER_MIN) return { ...base, error: `Vigie limit: at most ${FR24_PER_MIN} Flightradar24 lookups a minute, try again shortly` };
    recent.push(now);
    p = (async () => {
      const day = new Date().toISOString().slice(0, 10);
      if (!await reserveFr24(FR24_CREDITS_FULL, day)) throw new Error(FR24_DAY_ERROR);
      const u = new URL('/api/live/flight-positions/full', FR24_BASE);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v as string);
      u.searchParams.set('limit', '1');
      const t0 = Date.now();
      const res = await fetch(u, { headers: { Accept: 'application/json', 'Accept-Version': 'v1', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) { console.log(`[fr24] ${res.status} ${id} ${Date.now() - t0} ms`); await settleFr24(FR24_CREDITS_FULL, 0, day); throw new Error(refusal(res.status)); }
      const all = fr24Flights(await res.json());
      await settleFr24(FR24_CREDITS_FULL, all.length ? FR24_CREDITS_FULL * all.length : FR24_CREDITS_EMPTY, day);
      const f = all.find(x => matchesQuery(x, q)) ?? null;
      const other = !f && all.length ? describe(all[0]) : null;
      console.log(`[fr24] 200 ${f ? 'found' : other ? `OTHER FLIGHT (${other})` : 'empty'} ${id} ${Date.now() - t0} ms`);
      return { flight: f, other, n: all.length };
    })();
    inflight.set(ck, p);
    p.finally(() => inflight.delete(ck)).catch(() => {});
  }
  try {
    const { flight: f, other, n } = await p;
    const at = Date.now();
    if (!memo.has(ck) || memo.get(ck)!.expires <= at) {
      if (memo.size > 500) memo.delete(memo.keys().next().value as string);
      memo.set(ck, { flight: f, at, expires: at + (f ? FR24_TTL_MS : FR24_EMPTY_TTL_MS), other, n });
    }
    // FR24 charges per flight returned, a flight that is not the one asked included
    const credits = !mine ? 0 : n ? FR24_CREDITS_FULL * n : FR24_CREDITS_EMPTY;
    return { ...base, found: Boolean(f), flight: f, fetchedAt: new Date(at).toISOString(), cached: !mine, credits, ...(other ? { error: otherError(other) } : {}) };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------- arrivals / departures of one airport (on request)
// GET /api/live/flight-positions/light?bounds=N,S,W,E&airports=inbound:XXXX|outbound:XXXX&limit=N — 6 credits per flight
// returned (1 if none). The box keeps it to the aircraft around the airport; the limit caps the cost of one press.
const apMemo = new Map<string, { value: Fr24AirportResult; expires: number }>();
export const FR24_AP_TTL_MS = 60_000;

export function normalizeFr24Light(j: unknown): Array<{ h: string | null; c: string | null }> {
  const list = j && typeof j === 'object' ? (j as { data?: unknown }).data : null;
  if (!Array.isArray(list)) return [];
  return (list as Array<Record<string, unknown>>).map(x => ({ h: str(x.hex)?.toLowerCase() ?? null, c: str(x.callsign)?.toUpperCase() ?? null })).filter(x => x.h || x.c);
}

export async function fr24Airport(ap: string, dir: 'in' | 'out', bounds: string, limit = FR24_AIRPORT_LIMIT): Promise<Fr24AirportResult> {
  const key = env('VIGIE_FR24_KEY');
  const lim = Math.max(1, Math.min(200, Math.round(limit)));
  const base: Fr24AirportResult = { configured: Boolean(key), ap, dir, ac: [], fetchedAt: null, credits: 0, cached: false, capped: false, limit: lim, error: null };
  if (!key) return base;
  const ck = `${dir}:${ap}:${bounds}:${lim}`;
  const hit = apMemo.get(ck);
  if (hit && hit.expires > Date.now()) return { ...hit.value, cached: true, credits: 0 };
  const now = Date.now();
  recent = recent.filter(x => now - x < 60_000);
  if (recent.length >= FR24_PER_MIN) return { ...base, error: `Vigie limit: at most ${FR24_PER_MIN} Flightradar24 requests a minute, try again shortly` };
  recent.push(now);
  const most = lim * FR24_CREDITS_LIGHT;
  try {
    const day = new Date().toISOString().slice(0, 10);
    if (!await reserveFr24(most, day)) return { ...base, error: FR24_DAY_ERROR };
    const u = new URL('/api/live/flight-positions/light', FR24_BASE);
    u.searchParams.set('bounds', bounds);
    u.searchParams.set('airports', `${dir === 'in' ? 'inbound' : 'outbound'}:${ap}`);
    u.searchParams.set('limit', String(lim));
    const t0 = Date.now();
    const res = await fetch(u, { headers: { Accept: 'application/json', 'Accept-Version': 'v1', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) { console.log(`[fr24] ${res.status} ${dir}:${ap} ${Date.now() - t0} ms`); await settleFr24(most, 0, day); return { ...base, error: refusal(res.status) }; }
    const ac = normalizeFr24Light(await res.json());
    await settleFr24(most, ac.length ? ac.length * FR24_CREDITS_LIGHT : FR24_CREDITS_EMPTY, day);
    console.log(`[fr24] 200 ${dir === 'in' ? 'inbound' : 'outbound'}:${ap} ${ac.length} flights (limit ${lim}) ${Date.now() - t0} ms`);
    const value: Fr24AirportResult = { ...base, ac, fetchedAt: new Date().toISOString(), credits: ac.length ? ac.length * FR24_CREDITS_LIGHT : FR24_CREDITS_EMPTY, capped: ac.length >= lim };
    apMemo.set(ck, { value, expires: Date.now() + FR24_AP_TTL_MS });
    return value;
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

/** for tests */
export function _resetFr24(): void { recent = []; memo.clear(); inflight.clear(); apMemo.clear(); }
