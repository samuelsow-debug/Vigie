import { getCache } from '@vercel/functions';
import { env, guard, json, errorJson } from './http';

// Two opaque short-lived slots. No directory, decryption keys, or unauthenticated relay.
export async function POST(req: Request) {
  if (!env('VIGIE_PASSCODE')) return errorJson('Disabled', 403);
  const denied = await guard(req);
  if (denied) return denied;
  if (req.headers.get('origin') !== new URL(req.url).origin ||
      req.headers.get('content-type') !== 'application/json') return errorJson('Origin', 403);
  const size = Number(req.headers.get('content-length'));
  if (!size || size > 128000) return errorJson('Size', 413);
  const data = await req.json().catch(() => null);
  if (!data || typeof data.room !== 'string' || !/^[a-f0-9]{64}$/.test(data.room) ||
      !['a','b'].includes(data.slot) || typeof data.box !== 'string' ||
      !/^[A-Za-z0-9+/]{40,127900}={0,2}$/.test(data.box)) return errorJson('Invalid envelope');
  try {
    const cache = getCache({ namespace: 'vigie-shift-1' });
    await cache.set(data.room + data.slot, data.box, { ttl: 180, name: '' });
    const box = await cache.get(data.room + (data.slot === 'a' ? 'b' : 'a'));
    return json({ box: typeof box === 'string' ? box : null });
  } catch { return errorJson('Unavailable', 503); }
}
