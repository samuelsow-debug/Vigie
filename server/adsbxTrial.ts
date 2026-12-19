import { env, json, wrap } from './http';
import { normalizeAdsb, rateLimitUntil } from './traffic';

const host = 'adsbexchange-com1.p.rapidapi.com';
let retryAt = 0;

// A fixed Montréal test area. No credentials, hostname, or radius from the client.
export const adsbxTrial = wrap(async req => {
  if (env('VERCEL_ENV') !== 'preview' || env('VERCEL_GIT_COMMIT_REF') !== 'adsbx-trial')
    return json({ error: 'preview' }, { status: 404 });
  if (!env('VIGIE_PASSCODE')?.trim()) return json({ error: 'protection' }, { status: 403 });
  const key = env('VIGIE_ADSBX_RAPIDAPI_KEY')?.trim();
  if (!key) return json({ error: 'key' }, { status: 503 });
  if (req.method === 'GET') return json({ ready: true });
  if (req.method !== 'POST' || req.headers.get('x-vigie-trial') !== 'CYUL' ||
      req.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'request' }, { status: 403 });
  if (Date.now() < retryAt) return json({ error: 'limit', retryAt }, { status: 429 });
  retryAt = Date.now() + 15_000;
  try {
    const response = await fetch(`https://${host}/v2/lat/45.47/lon/-73.74/dist/50/`, {
      headers: { 'x-rapidapi-host': host, 'x-rapidapi-key': key, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(22000),
    });
    if (response.status === 429) {
      retryAt = Math.max(retryAt, rateLimitUntil(response));
      return json({ error: 'limit', retryAt }, { status: 429 });
    }
    if (!response.ok) {
      // Return only known categories. Provider messages may include credentials.
      const body = await response.json().catch(() => null);
      const message = typeof body?.message === 'string' ? body.message : '';
      const error = /invalid api key/i.test(message) ? 'invalidKey' :
        /not subscribed/i.test(message) ? 'subscription' : 'provider';
      return json({ error, status: response.status }, { status: 502 });
    }
    const body = await response.json();
    if (!Array.isArray(body?.ac ?? body?.aircraft) || body.error ||
        (body.msg && !/^(no error|ok)$/i.test(body.msg))) throw new Error();
    const stamp = Number(body.now);
    const at = stamp < 1e12 ? stamp * 1000 : stamp;
    if (!Number.isFinite(at) || Date.now() - at > 60_000 || at > Date.now() + 10_000)
      return json({ error: 'timestamp' }, { status: 502 });
    const remaining = response.headers.get('x-ratelimit-requests-remaining');
    return json({ ...normalizeAdsb(body), at, retryAt,
      remaining: remaining && /^\d+$/.test(remaining) ? Number(remaining) : null });
  } catch (err) {
    if (err instanceof Error && err.name === 'TimeoutError')
      return json({ error: 'timeout' }, { status: 504 });
    return json({ error: 'provider' }, { status: 502 });
  }
});
