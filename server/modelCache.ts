import { get, put } from '@vercel/blob';
import { refreshMs, usableForecast, type Forecast, type ForecastSnapshot, type Model, type ForecastIssue } from '../shared/modelForecast';
import { cached, env, UpstreamError } from './http';

const memory = new Map<string, ForecastSnapshot>();

export function forecastIssue(e: unknown): ForecastIssue {
  if (e instanceof UpstreamError && e.status === 429) return 'limited';
  if (e instanceof Error && /timeout|timed out/i.test(e.name + e.message)) return 'timeout';
  return e instanceof UpstreamError ? 'unavailable' : 'incomplete';
}

// Keep the original acquisition time through cold starts and failed refreshes.
// A short shared request window also limits simultaneous retries during outages.
export async function modelSnapshot(icao: string, model: Model, load: () => Promise<Forecast>) {
  const path = 'vigie/models/v1/' + model + '/' + icao + '.json';
  const result = await cached(path, 10_000, async (): Promise<ForecastSnapshot> => {
    let previous = memory.get(path);
    const fresh = () => previous && usableForecast(previous, icao, model, Date.now()) &&
      Date.now() - previous.fetchedAt < refreshMs;
    if (previous && fresh()) return previous;
    const durable = env('BLOB_STORE_ID') || env('BLOB_READ_WRITE_TOKEN');
    let etag: string | undefined;
    if (durable) {
      try {
        const file = await get(path, { access: 'private', useCache: false, abortSignal: AbortSignal.timeout(2000) });
        if (file?.statusCode === 200) {
          etag = file.blob.etag;
          if (file.blob.size < 256_000) {
            const saved: ForecastSnapshot = await new Response(file.stream).json();
            if (usableForecast(saved, icao, model, Date.now()) && (!previous || saved.fetchedAt > previous.fetchedAt))
              previous = saved;
          }
        }
      } catch { console.warn('Model cache read failed', model, icao); }
    }
    if (!previous || !fresh()) {
      try {
        previous = { ...await load(), fetchedAt: Date.now(), stale: false };
      } catch (e) {
        if (!previous || !usableForecast(previous, icao, model, Date.now())) throw e;
        return { ...previous, stale: true, issue: forecastIssue(e) };
      }
      if (durable) {
        try {
          await put(path, JSON.stringify(previous), { access: 'private', addRandomSuffix: false,
            contentType: 'application/json', abortSignal: AbortSignal.timeout(2000),
            ...(etag ? { ifMatch: etag } : { allowOverwrite: false }) });
        } catch { console.warn('Model cache write failed or superseded', model, icao); }
      }
    }
    if (memory.size >= 256) memory.delete(memory.keys().next().value!);
    memory.set(path, previous);
    return previous;
  }, { staleMaxMs: 0 });
  return result.value;
}
