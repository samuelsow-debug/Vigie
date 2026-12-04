// Flightradar24 API (paid, credit-metered): one aircraft looked up on request, never polled.
// Documented endpoint: GET https://fr24api.flightradar24.com/api/live/flight-positions/full with callsigns= or
// registrations= and limit=1, headers Accept-Version: v1 and Authorization: Bearer <VIGIE_FR24_KEY> (FR24's own SDK).
// Credits (FR24 credit table): 8 per flight returned, 1 for an empty answer. The key stays on the server; answers are
// kept 10 minutes (empty ones 2) so reopening an aircraft costs nothing, and lookups are capped per minute.
import { env } from './http';
import { FR24_CREDITS_EMPTY, FR24_CREDITS_FULL, fr24Query, type Fr24Flight, type Fr24Result } from '../shared/traffic';

export const FR24_BASE = 'https://fr24api.flightradar24.com';
export const FR24_TTL_MS = 10 * 60_000;
export const FR24_EMPTY_TTL_MS = 2 * 60_000;
/** at most this many upstream lookups per minute from one server instance (FR24's Explorer plan allows 10) */
export const FR24_PER_MIN = 8;

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
let recent: number[] = [];
const memo = new Map<string, { flight: Fr24Flight | null; at: number; expires: number }>();
const inflight = new Map<string, Promise<Fr24Flight | null>>();

/** FR24 "full" record → the fields Vigie shows. */
export function normalizeFr24(j: unknown): Fr24Flight | null {
  const list = j && typeof j === 'object' ? (j as { data?: unknown }).data : null;
  if (!Array.isArray(list) || !list.length) return null;
  const x = list[0] as Record<string, unknown>;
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
    return { ...base, found: Boolean(hit.flight), flight: hit.flight, fetchedAt: new Date(hit.at).toISOString(), cached: true };
  }
  let p = inflight.get(ck);
  const mine = !p; // only the request that asked FR24 reports the credits spent
  if (!p) {
    const now = Date.now();
    recent = recent.filter(t => now - t < 60_000);
    if (recent.length >= FR24_PER_MIN) return { ...base, error: `Vigie limit: at most ${FR24_PER_MIN} Flightradar24 lookups a minute, try again shortly` };
    recent.push(now);
    p = (async () => {
      const u = new URL('/api/live/flight-positions/full', FR24_BASE);
      for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v as string);
      u.searchParams.set('limit', '1');
      const t0 = Date.now();
      const res = await fetch(u, { headers: { Accept: 'application/json', 'Accept-Version': 'v1', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
      if (!res.ok) { console.log(`[fr24] ${res.status} ${id} ${Date.now() - t0} ms`); throw new Error(refusal(res.status)); }
      const f = normalizeFr24(await res.json());
      console.log(`[fr24] 200 ${f ? 'found' : 'empty'} ${id} ${Date.now() - t0} ms`);
      return f;
    })();
    inflight.set(ck, p);
    p.finally(() => inflight.delete(ck)).catch(() => {});
  }
  try {
    const f = await p;
    const at = Date.now();
    if (!memo.has(ck) || memo.get(ck)!.expires <= at) {
      if (memo.size > 500) memo.delete(memo.keys().next().value as string);
      memo.set(ck, { flight: f, at, expires: at + (f ? FR24_TTL_MS : FR24_EMPTY_TTL_MS) });
    }
    return { ...base, found: Boolean(f), flight: f, fetchedAt: new Date(at).toISOString(), cached: !mine, credits: !mine ? 0 : f ? FR24_CREDITS_FULL : FR24_CREDITS_EMPTY };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}

/** for tests */
export function _resetFr24(): void { recent = []; memo.clear(); inflight.clear(); }
