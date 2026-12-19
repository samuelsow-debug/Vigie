import { AIRSIT_MAX, currentAirSit, parseAirSit, type AirSitResult } from '../shared/airsit';
import { cached, env, json, wrap } from './http';
import { handleTracks as standardTracks } from './handlers';
import { adsbxTrial } from './adsbxTrial';

const guardedAirSit = wrap(async () => json(await airSit()));
export function handleTracks(req: Request) {
  if (new URL(req.url).searchParams.get('what') === 'adsbx-trial') return adsbxTrial(req);
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, { status: 405 });
  return new URL(req.url).searchParams.get('what') === 'airsit' ? guardedAirSit(req) : standardTracks(req);
}

// Only the protected trial deployment. The request cannot choose the upstream host or supply credentials.
export async function airSit(): Promise<AirSitResult> {
  const endpoint = env('VIGIE_AIRSIT_URL')?.trim();
  if (!endpoint || !env('VIGIE_PASSCODE')?.trim() || env('VERCEL_ENV') !== 'preview' ||
      env('VERCEL_BRANCH_URL') !== 'vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app') return { status: 'off' };
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !(url.hostname === 'navcanada.ca' || url.hostname.endsWith('.navcanada.ca')) ||
        url.pathname.includes('/workspace/')) return { status: 'error' };
    const token = env('VIGIE_AIRSIT_TOKEN')?.trim();
    const result = await cached('airsit:' + url.href, 5000, async () => {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(6500), redirect: 'error', cache: 'no-store', credentials: 'omit',
        headers: { Accept: 'application/geo+json, application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      });
      if (!response.ok || !response.body || !/^application\/(?:geo\+)?json\b/i.test(response.headers.get('content-type') ?? '')) throw Error();
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let body = '', bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 1024 * AIRSIT_MAX) { await reader.cancel(); throw Error(); }
        body += decoder.decode(value, { stream: true });
      }
      return parseAirSit(JSON.parse(body + decoder.decode()), Date.now());
    }, { staleMaxMs: 0 });
    if (result.stale) return { status: 'error' };
    return currentAirSit(result.value, Date.now());
  } catch {
    return { status: 'error' };
  }
}
