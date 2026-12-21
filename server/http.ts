// Runtime-agnostic HTTP helpers: upstream fetch with timeouts, in-memory TTL cache with
// request de-duplication, JSON responses, and optional passcode protection.
import type { SourceStatus } from '../shared/types';

export const VERSION = '4.1.1';
export const USER_AGENT = `Vigie/${VERSION} (aviation ops situational awareness; low-frequency cached polling)`;

const env = (k: string): string | undefined => {
  try { return (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env?.[k]; } catch { return undefined; }
};
export { env };

export class UpstreamError extends Error {
  constructor(message: string, public status?: number) { super(message); }
}

export async function fetchUpstream(url: string, opts: { timeoutMs?: number; headers?: Record<string, string>; accept?: string } = {}): Promise<{ text: string; status: number; ms: number; contentType: string }> {
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: opts.accept ?? '*/*', ...(opts.headers ?? {}) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
      redirect: 'follow',
    });
  } catch (e) {
    const msg = e instanceof Error ? (e.name === 'TimeoutError' ? `timeout after ${opts.timeoutMs ?? 8000} ms` : e.message) : String(e);
    throw new UpstreamError(msg);
  }
  const text = await res.text();
  if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status);
  return { text, status: res.status, ms: Date.now() - t0, contentType: res.headers.get('content-type') ?? '' };
}

/** Binary upstream fetch (images), same timeouts and errors as fetchUpstream. */
export async function fetchUpstreamBytes(url: string, opts: { timeoutMs?: number; accept?: string } = {}): Promise<{ base64: string; bytes: number; contentType: string }> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: opts.accept ?? '*/*' }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000), redirect: 'follow' });
  } catch (e) {
    throw new UpstreamError(e instanceof Error ? (e.name === 'TimeoutError' ? `timeout after ${opts.timeoutMs ?? 8000} ms` : e.message) : String(e));
  }
  if (!res.ok) throw new UpstreamError(`HTTP ${res.status}`, res.status);
  const buf = new Uint8Array(await res.arrayBuffer());
  return { base64: Buffer.from(buf).toString('base64'), bytes: buf.length, contentType: res.headers.get('content-type') ?? '' };
}

interface Entry<T> { value: T; expires: number; fetchedAt: number; }
const store = new Map<string, Entry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
const MAX_ENTRIES = 800;

/**
 * Cached + de-duplicated call. Concurrent callers share one upstream request.
 * On upstream failure, a previous value (if any, up to staleMaxMs old) is returned with stale=true —
 * callers must surface the original fetchedAt, never "now", so old bulletins never look new.
 */
export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>, opts: { force?: boolean; staleMaxMs?: number } = {}): Promise<{ value: T; fetchedAt: number; cached: boolean; stale: boolean; error?: string }> {
  const now = Date.now();
  const hit = store.get(key) as Entry<T> | undefined;
  // "force" is honoured only if the entry is older than 20 s (protects upstreams from refresh storms)
  const forceOk = opts.force && (!hit || now - hit.fetchedAt > 20_000);
  if (hit && hit.expires > now && !forceOk) return { value: hit.value, fetchedAt: hit.fetchedAt, cached: true, stale: false };
  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fn();
    inflight.set(key, p);
    p.finally(() => inflight.delete(key)).catch(() => {});
  }
  try {
    const value = await p;
    const fetchedAt = Date.now();
    if (store.size > MAX_ENTRIES) store.delete(store.keys().next().value as string);
    store.set(key, { value, expires: fetchedAt + ttlMs, fetchedAt });
    return { value, fetchedAt, cached: false, stale: false };
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    if (hit && now - hit.fetchedAt <= (opts.staleMaxMs ?? 30 * 60_000)) return { value: hit.value, fetchedAt: hit.fetchedAt, cached: true, stale: true, error: err };
    throw e;
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  });
  await Promise.all(workers);
  return out;
}

export function status(source: string, r: { fetchedAt: number; cached: boolean; stale: boolean; error?: string } | null, extra: Partial<SourceStatus> = {}): SourceStatus {
  if (!r) return { source, ok: false, ...extra };
  return { source, ok: !r.stale, fetchedAt: new Date(r.fetchedAt).toISOString(), cached: r.cached, ...(r.stale ? { error: `upstream failed (${r.error}); showing last good copy` } : {}), ...extra };
}

// ---------------------------------------------------------------- responses

export function json(data: unknown, opts: { status?: number; sMaxAge?: number; swr?: number } = {}): Response {
  const authOn = Boolean(env('VIGIE_PASSCODE'));
  const cc = authOn || !opts.sMaxAge
    ? 'private, no-store'
    : `public, max-age=0, s-maxage=${opts.sMaxAge}, stale-while-revalidate=${opts.swr ?? opts.sMaxAge}`;
  return new Response(JSON.stringify(data), {
    status: opts.status ?? 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cc, 'x-content-type-options': 'nosniff' },
  });
}

export const errorJson = (message: string, status = 400) => json({ error: message }, { status });

/** Parse ?ids=CYUL,CYYZ — 4-letter ICAO only, max 20. */
export function parseIds(url: URL, max = 20): string[] {
  const raw = (url.searchParams.get('ids') ?? '').toUpperCase();
  return [...new Set(raw.split(/[,\s]+/).filter(x => /^[A-Z]{4}$/.test(x)))].slice(0, max);
}

// ---------------------------------------------------------------- optional passcode

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
/** True on the public site when no passcode is set: licensed data and paid requests are refused there. (Previews have
 *  Vercel's own access protection; a local server has no VERCEL_ENV.) */
export const unprotected = () => env('VERCEL_ENV') === 'production' && !env('VIGIE_PASSCODE')?.trim();

export const SESSION_MS = 30 * 86_400_000;
async function mac(passcode: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(`vigie:${passcode}:${env('VIGIE_SESSION_SALT') ?? 'v1'}`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
/** A session: its end (seconds) and a signature of it. It ends for the server too, not only in the browser. Changing
 *  the passcode or VIGIE_SESSION_SALT ends every session. */
export const sessionToken = async (passcode: string, until = Date.now() + SESSION_MS) => {
  const exp = String(Math.floor(until / 1000));
  return `${exp}.${await mac(passcode, exp)}`;
};
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Returns a 401 Response when a passcode is configured and the request lacks a valid session cookie. */
export async function guard(req: Request): Promise<Response | null> {
  const pass = env('VIGIE_PASSCODE');
  if (!pass) return null;
  const m = /(?:^|;\s*)vigie_session=(\d{1,12})\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie') ?? '');
  if (m && Number(m[1]) * 1000 > Date.now() && same(m[2], await mac(pass, m[1]))) return null;
  return json({ error: 'authentication required', auth: true }, { status: 401 });
}

// Wrong passcodes are counted per client address, in this server instance: after `max` of them within the window,
// further attempts from that address are refused until the window has passed (1.55). It slows guessing down; it is
// not a lock on the account: sessions already open keep working, and other instances count on their own.
export const AUTH_LIMIT = { max: 8, windowMs: 10 * 60_000, delayMs: 600 };
const authFails = new Map<string, number[]>();
const clientOf = (req: Request) => (req.headers.get('x-real-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim();

export async function handleAuth(req: Request): Promise<Response> {
  const pass = env('VIGIE_PASSCODE');
  if (req.method === 'GET') return json({ required: Boolean(pass), ok: pass ? !(await guard(req)) : true });
  if (!pass) return json({ required: false, ok: true });
  const who = clientOf(req), at = Date.now();
  const recent = (authFails.get(who) ?? []).filter(t => at - t < AUTH_LIMIT.windowMs);
  if (recent.length >= AUTH_LIMIT.max) {
    const waitSec = Math.max(1, Math.ceil((recent[0] + AUTH_LIMIT.windowMs - at) / 1000));
    const res = json({ ok: false, error: 'too many attempts', retryAfterSec: waitSec }, { status: 429 });
    res.headers.set('retry-after', String(waitSec));
    return res;
  }
  let body: { passcode?: string } = {};
  try { body = await req.json(); } catch { /* empty */ }
  // constant-ish time compare via hashes
  if (typeof body.passcode !== 'string' || !body.passcode || !same(await sha256(body.passcode), await sha256(pass))) {
    recent.push(at);
    if (authFails.size > 5000) for (const [k, v] of authFails) if (!v.some(t => at - t < AUTH_LIMIT.windowMs)) authFails.delete(k);
    authFails.set(who, recent);
    await new Promise(r => setTimeout(r, AUTH_LIMIT.delayMs));
    return json({ ok: false, error: 'invalid passcode', left: Math.max(0, AUTH_LIMIT.max - recent.length) }, { status: 401 });
  }
  authFails.delete(who);
  const token = await sessionToken(pass);
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'set-cookie': `vigie_session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
    },
  });
}

export function wrap(handler: (req: Request, url: URL) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    try {
      const denied = await guard(req);
      if (denied) return denied;
      return await handler(req, new URL(req.url));
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  };
}
