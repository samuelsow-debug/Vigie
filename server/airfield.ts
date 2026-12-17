// A provider adapter, separate from the public AeroView website. The endpoint and any
// authentication headers are supplied only on the server. Never pass raw provider data to clients.
import { parseFieldReport, type FieldResponse } from '../shared/airfield';
import { cached, env, mapLimit, USER_AGENT } from './http';

export async function airfieldObservations(ids: string[], force: boolean): Promise<FieldResponse> {
  const template = env('VIGIE_AIRFIELD_URL');
  const airports: FieldResponse['airports'] = {};
  if (!template || (!env('VIGIE_PASSCODE') && env('VERCEL_ENV') !== 'preview')) return { configured: false, airports };
  await mapLimit(ids.filter(id => /^C[A-Z]{3}$/.test(id)).slice(0,16), 4, async icao => {
    try {
      if (!template.includes('{icao}')) throw Error();
      const url = new URL(template.replaceAll('{icao}',icao));
      if (url.protocol !== 'https:' || url.username || url.password || url.hostname !== new URL(template).hostname) throw Error();
      const result = await cached('field:v1:' + icao, 45_000, async () => {
        const headers = new Headers(JSON.parse(env('VIGIE_AIRFIELD_HEADERS') || '{}'));
        headers.set('accept','application/json');
        headers.set('user-agent',USER_AGENT);
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(4200), redirect: 'error', cache: 'no-store' });
        if (!response.ok || !/application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) throw Error();
        const body = await response.text();
        if (body.length > 64_000) throw Error();
        return parseFieldReport(JSON.parse(body), icao);
      }, { force, staleMaxMs: 0 });
      airports[icao] = result.stale ? null : result.value;
    } catch { airports[icao] = null; }
  });
  return { configured:true, airports };
}
