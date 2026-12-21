// Daily ceiling on Flightradar24 credits (paid), shared by every server instance through the private Blob store that the
// AI budget uses. The most a request can cost is counted before it is sent, then replaced by what it did cost.
// Without a Blob store, or when it cannot be reached, each instance counts on its own.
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

/** Add `delta` credits to today's count; false when that would pass the ceiling (nothing is counted then). */
async function change(delta: number): Promise<boolean> {
  const limit = fr24DailyLimit();
  memory = rolled(memory);
  if (delta > 0 && memory.used + delta > limit) return false;
  if (env('BLOB_STORE_ID')?.trim() || env('BLOB_READ_WRITE_TOKEN')?.trim()) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { state, etag } = await readShared();
        if (delta > 0 && state.used + delta > limit) return false;
        await put(path, JSON.stringify({ day: state.day, used: Math.max(0, state.used + delta) }), {
          access: 'private', addRandomSuffix: false, contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        });
        break;
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError) continue;
        console.log('[fr24] shared credit count unavailable, counting in this instance only');
        break;
      }
    }
  }
  memory.used = Math.max(0, memory.used + delta);
  return true;
}

export const reserveFr24 = (max: number) => change(max);
/** The request cost `actual` of the `max` credits counted for it. */
export const settleFr24 = async (max: number, actual: number) => { if (actual !== max) await change(actual - max); };
export const FR24_DAY_ERROR = 'Vigie limit: the Flightradar24 credits allowed for today are used up (resets at 0000Z)';
