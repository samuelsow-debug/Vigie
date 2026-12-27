// OpenSky REST state vectors. No Vigie or ADSB.lol credentials leave this module.
// https://openskynetwork.github.io/opensky-api/rest.html
import { cached } from './http';
import type { TrafficAc, TrafficResult } from '../shared/traffic';

let retryAt = 0;
let lastFailure: OpenSkyUnavailable | undefined;
export function resetOpenSky() { retryAt = 0; lastFailure = undefined; }
export class OpenSkyUnavailable extends Error {
  constructor(readonly status?: number, readonly reason?: TrafficResult['area']['openSkyFailure']) {
    super(status ? 'OpenSky HTTP ' + status : 'OpenSky ' + reason);
  }
}
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const scaled = (value: unknown, factor: number) => finite(value) ? Math.round(value * factor) : null;
const sources = ['adsb_icao', 'other', 'mlat', 'flarm'];

export function parseStates(body: unknown) {
  const data = body as { time?: unknown; states?: unknown } | null;
  if (!data || !finite(data.time) || !(Array.isArray(data.states) || data.states === null))
    throw new Error('Invalid OpenSky response');
  const at = data.time * 1000;
  if (Date.now() - at >= 60_000 || at > Date.now() + 10_000) throw new Error('Old OpenSky response');
  const ac: TrafficAc[] = [];
  for (const row of data.states ?? []) {
    if (!Array.isArray(row)) continue;
    const [hex, call, , positionTime, , lon, lat, baro, ground, speed, track, climb, , geometric, squawk, , source] = row;
    if (typeof hex !== 'string' || !/^[0-9a-f]{6}$/i.test(hex) || !finite(lat) || Math.abs(lat) > 90 ||
        !finite(lon) || Math.abs(lon) > 180 || !finite(positionTime) || data.time - positionTime > 60 ||
        positionTime > data.time + 10) continue;
    const geom = !ground && !finite(baro) && finite(geometric);
    ac.push({
      h: hex.toLowerCase(), c: typeof call === 'string' ? call.trim() || null : null,
      t: null, r: null, lat, lon, a: ground ? 'gnd' : scaled(geom ? geometric : baro, 1 / 0.3048),
      ...(geom ? { ag: true as const } : {}), gs: scaled(speed, 3600 / 1852), trk: finite(track) ? track : null,
      vr: scaled(climb, 60 / 0.3048), sq: typeof squawk === 'string' ? squawk : null, em: null,
      age: Math.max(0, data.time - positionTime), src: sources[source] ?? 'other',
    });
  }
  return { at, ac };
}

async function states(south: number, north: number, west: number, east: number) {
  const query = `lamin=${south}&lamax=${north}&lomin=${west}&lomax=${east}`;
  const result = await cached('opensky:' + query, 55_000, async () => {
    if (Date.now() < retryAt && lastFailure) throw lastFailure;
    const signal = AbortSignal.timeout(6500);
    try {
      const response = await fetch('https://opensky-network.org/api/states/all?' + query, {
        signal, headers: { accept: 'application/json', 'user-agent': 'Vigie traffic map' },
      });
      if (!response.ok) {
        const seconds = Number(response.headers.get('x-rate-limit-retry-after-seconds') ?? response.headers.get('retry-after'));
        const pause = response.status === 429 ? (Number.isFinite(seconds) && seconds > 0 ? seconds : 900)
          : response.status === 403 ? 900 : 60;
        retryAt = Math.max(retryAt, Date.now() + pause * 1000);
        lastFailure = new OpenSkyUnavailable(response.status);
        throw lastFailure;
      }
      const credits = response.headers.get('x-rate-limit-remaining');
      return { ...parseStates(await response.json()), credits: credits && Number.isFinite(+credits) ? +credits : null };
    } catch (e) {
      if (e instanceof OpenSkyUnavailable) throw e;
      const code = (e as { cause?: { code?: string } })?.cause?.code;
      const reason = signal.aborted || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT'
        ? 'timeout' : e instanceof TypeError ? 'network' : 'invalid';
      // During a transport outage serve the backup without waiting on every pan.
      if (Date.now() >= retryAt) {
        retryAt = Date.now() + (reason === 'invalid' ? 60_000 : 300_000);
        lastFailure = new OpenSkyUnavailable(undefined, reason);
      }
      throw lastFailure ?? new OpenSkyUnavailable(undefined, reason);
    }
  }, { staleMaxMs: 0 });
  if (result.stale) throw new Error('Stale OpenSky response');
  return result.value;
}

export async function openSkyTraffic(lat: number, lon: number, box: string): Promise<TrafficResult> {
  const [south, north, west, east] = box.split(',').map(Number);
  const spans = west <= east ? [[west, east]] : [[west, 180], [-180, east]];
  const parts = await Promise.all(spans.filter(([a, b]) => a < b).map(([a, b]) => states(south, north, a, b)));
  if (!parts.length) throw new Error('Empty longitude range');
  const ac = parts.length === 1 ? parts[0].ac :
    [...new Map(parts.flatMap(p => p.ac.map(x => [x.h, x] as const))).values()];
  const credits = parts.flatMap(p => p.credits == null ? [] : [p.credits]);
  return {
    area: { lat, lon, r: 0, box, openSky: true }, ac, total: ac.length,
    fetchedAt: new Date(Math.min(...parts.map(p => p.at))).toISOString(),
    quotaLeft: credits.length ? Math.min(...credits) : null, configured: true,
    source: 'The OpenSky Network · https://opensky-network.org/',
  };
}
