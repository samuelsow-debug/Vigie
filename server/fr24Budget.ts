// Daily ceiling on Flightradar24 credits (paid), shared by every server instance through the private Blob store that the
// AI budget uses. The most a request can cost is counted before it is sent, then replaced by what it did cost.
// Production needs a shared counter. Only local development and previews without a store use memory.
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { env } from './http';

const path = 'vigie/fr24/credits-v1.json';
/** VIGIE_FR24_DAILY_CREDITS replaces it. A press on an airport costs up to 300 credits, an aircraft 8. */
export const FR24_DAILY_DEFAULT = 3000;
export const fr24DailyLimit = () => {
  const raw = env('VIGIE_FR24_DAILY_CREDITS')?.trim(), n = Number(raw);
  return raw && Number.isSafeInteger(n) && n >= 0 ? n : FR24_DAILY_DEFAULT;
};

type State = { day: string; used: number };
const today = () => new Date().toISOString().slice(0, 10);
let memory: State = { day: '', used: 0 };
export function _resetFr24Budget() { memory = { day: '', used: 0 }; }
const rolled = (s: State): State => (s.day === today() ? s : { day: today(), used: 0 });

async function readShared(): Promise<{ state: State; etag: string | null }> {
  // the version is read before the content, so a write in between makes ours fail instead of being lost
  const meta = await head(path).catch(e => { if (e instanceof BlobNotFoundError) return null; throw e; });
  if (!meta) return { state: rolled({ day: '', used: 0 }), etag: null };
  const file = await get(path, { access: 'private', useCache: false });
  if (!file || file.statusCode !== 200) throw new Error('unreadable');
  const s = JSON.parse(await new Response(file.stream).text()) as State;
  if (typeof s?.day !== 'string' || !Number.isSafeInteger(s.used) || s.used < 0) throw new Error('unreadable');
  return { state: rolled(s), etag: meta.etag };
}

const unavailable = 'Flightradar24 paused because the shared credit balance cannot be verified. Try again later.';

async function change(delta: number, day: string): Promise<boolean> {
  const limit = fr24DailyLimit();
  const shared = env('BLOB_STORE_ID')?.trim() || env('BLOB_READ_WRITE_TOKEN')?.trim();
  if (!shared) {
    if (env('VERCEL_ENV') === 'production') throw new Error(unavailable);
    memory = rolled(memory);
    if (memory.day !== day || (delta > 0 && memory.used + delta > limit)) return false;
    memory.used = Math.max(0, memory.used + delta);
    return true;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { state, etag } = await readShared();
      if (state.day !== day) throw new Error(unavailable);
      if (delta > 0 && state.used + delta > limit) return false;
      await put(path, JSON.stringify({ day, used: Math.max(0, state.used + delta) }), {
        access: 'private', addRandomSuffix: false, contentType: 'application/json',
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
      });
      if (today() !== day) throw new Error(unavailable);
      return true;
    } catch (e) {
      if (!(e instanceof BlobPreconditionFailedError)) break;
    }
  }
  throw new Error(unavailable);
}

export const reserveFr24 = (max: number, day = today()) => change(max, day);
/** Never refund an old reservation against the new UTC day. If a refund fails,
 * leave the original reservation in place and still deliver the paid response. */
export async function settleFr24(max: number, actual: number, day = today()) {
  if (actual === max || day !== today()) return;
  try { await change(actual - max, day); }
  catch { console.warn('[fr24] credit adjustment unavailable, retaining reservation'); }
}
export const FR24_DAY_ERROR = 'Vigie limit: the Flightradar24 credits allowed for today are used up (resets at 0000Z)';
