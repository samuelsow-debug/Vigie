import { describe, expect, it, vi } from 'vitest';
import { trafficHandover, wideCanadaView, viewArea, startTrafficPolling, type TrafficState } from '../src/views/MapTraffic';

vi.mock('leaflet', () => ({ default: {} }));
vi.mock('react', () => ({ useEffect: vi.fn(), useRef: vi.fn(), useState: vi.fn() }));

function view(south: number, north: number, west: number, east: number) {
  return viewArea({
    getCenter: () => ({ lat: (south + north) / 2, lng: (west + east) / 2 }),
    getBounds: () => ({
      getNorthEast: () => ({ lat: north, lng: east }),
      getNorthWest: () => ({ lat: north, lng: west }),
      getSouthEast: () => ({ lat: south, lng: east }),
      getSouthWest: () => ({ lat: south, lng: west }),
    }),
  } as unknown as Parameters<typeof viewArea>[0]);
}

describe('live map traffic bounds', () => {
  it('keeps local views on the point endpoint', () => {
    expect(view(43, 44, -79, -78).box).toBeUndefined();
  });
  it('switches to Canada for wide Canadian views only', () => {
    expect(wideCanadaView(view(43, 44, -79, -78))).toBe(false);
    expect(wideCanadaView(view(41, 54, -87, -65))).toBe(true);
    expect(wideCanadaView(view(40, 83, -145, -45))).toBe(true);
    expect(wideCanadaView(view(50, 75, 0, 40))).toBe(false);
  });
  it('rounds all four edges outward', () => {
    expect(view(33.11, 60.9, -128.03, -55.95).box).toBe('33,61,-128.25,-55.75');
  });
  it('wraps the date line and requests the whole longitude range for repeated worlds', () => {
    expect(view(-10, 10, 170, 190).box).toBe('-10,10,170,-170');
    expect(view(-85, 85, -230, 230).box).toBe('-85,85,-180,180');
  });
});

it('does not invent a 250 NM circle when the first wide request fails', async () => {
  const area = view(40, 60, -120, -65);
  const states: TrafficState[] = [];
  vi.stubGlobal('fetch', async () => Response.json({ ac: [], fetchedAt: null, error: 'adsb.fi: HTTP 401',
    area: { ...area, regions: [], openSkyStatus: 403 } }));
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 30, demo: false,
    onState: state => states.push(state) });
  try {
    await vi.waitFor(() => expect(states.at(-1)?.state).toBe('error'));
    expect(states.at(-1)).toMatchObject({ capped: false, area: { box: area.box, openSkyStatus: 403 } });
  } finally { poll.stop(); vi.unstubAllGlobals(); }
});

it('rotates Canadian batches without refetching on pan and expires them separately', async () => {
  vi.useFakeTimers();
  const area = { ...view(41, 84, -142, -52), canada: true };
  const states: TrafficState[] = [];
  let visible = true;
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    const n = requests.length;
    return Response.json({ area: { ...area, requestedRegions: 3, regions: [{ lat: n, lon: -97, r: 250 }] },
      fetchedAt: new Date().toISOString(), ac: n === 4 ? [] : [{ h: 'abcdef', lat: n }, { h: 'c0000' + n }] });
  });
  const poll = startTrafficPolling({ area: () => area, visible: () => visible, everySec: 30, demo: false,
    onState: state => states.push(state) });
  try {
    await vi.advanceTimersByTimeAsync(500);
    poll.move();
    poll.visibility();
    await vi.advanceTimersByTimeAsync(101000);
    expect(requests.map(url => new URL(url, 'https://example.org').searchParams.get('canada'))).toEqual(['1', '2', '3']);
    expect(states.at(-1)?.ac).toHaveLength(4);
    expect(states.at(-1)?.ac[0].lat).toBe(3);
    expect(states.at(-1)?.area?.regions).toHaveLength(3);
    expect(states.at(-1)?.scanning).toBe(false);
    await vi.advanceTimersByTimeAsync(50000);
    expect(requests[3]).toContain('canada=1');
    expect(states.at(-1)?.ac.map(x => x.h)).toEqual(['abcdef', 'c00002', 'c00003']);
    expect(states.at(-1)?.area?.regions).toHaveLength(3);
    visible = false;
    poll.visibility();
    await vi.advanceTimersByTimeAsync(210000);
    expect(requests).toHaveLength(4);
    expect(states.at(-1)?.ac.map(x => x.h)).toEqual(['abcdef', 'c00003']);
    await vi.advanceTimersByTimeAsync(160000);
    expect(states.at(-1)).toMatchObject({ stale: true, ac: [] });
    visible = true;
    poll.visibility();
    await vi.advanceTimersByTimeAsync(10);
    expect(requests).toHaveLength(5);
    expect(requests[4]).toContain('canada=2');
    expect(states.at(-1)?.ac).toHaveLength(2);
    poll.stop();
    await vi.advanceTimersByTimeAsync(300000);
    expect(requests).toHaveLength(5);
  } finally { poll.stop(); vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it('automatically recovers from a failed Canada request and respects the provider cooldown', async () => {
  vi.useFakeTimers();
  const area = { ...view(41, 84, -142, -52), canada: true };
  const states: TrafficState[] = [];
  const fetcher = vi.fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ area: { ...area, requestedRegions: 39 }, ac: [], fetchedAt: null,
      retryAt: new Date(Date.now() + 240000).toISOString() }))
    .mockImplementation(async () => Response.json({ area: { ...area, openSky: true }, ac: [], fetchedAt: new Date().toISOString() }));
  vi.stubGlobal('fetch', fetcher);
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 30, demo: false,
    onState: state => states.push(state) });
  try {
    await vi.advanceTimersByTimeAsync(61000);
    expect(states.at(-1)?.state).toBe('quota');
    poll.visibility();
    await vi.advanceTimersByTimeAsync(178000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(states.at(-1)?.area?.openSky).toBe(true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally { poll.stop(); vi.unstubAllGlobals(); vi.useRealTimers(); }
});

it('keeps personal Canada traffic updating for 24 hours with only adsb.fi point requests when OpenSky is down', async () => {
  const { traffic, _resetTraffic } = await import('../server/traffic');
  vi.useFakeTimers();
  _resetTraffic();
  vi.stubEnv('BLOB_STORE_ID', '');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
  const area = { ...view(41, 84, -142, -52), canada: true };
  let lastStart = 0, minInterval = Infinity, upstream = 0, unexpected = 0, full = 0, expired = 0;
  const batches = [0, 0, 0];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://vigieaero.ca');
    if (url.pathname === '/api/tracks') {
      const batch = Number(url.searchParams.get('canada'));
      batches[batch - 1]++;
      return Response.json(await traffic(60, -97, 250, area.box, batch));
    }
    if (url.hostname === 'opensky-network.org') return new Response(null, { status: 403 });
    if (url.hostname !== 'opendata.adsb.fi' || new Headers(init?.headers).has('x-api-key')) unexpected++;
    minInterval = Math.min(minInterval, Date.now() - lastStart);
    lastStart = Date.now();
    upstream++;
    await new Promise(resolve => setTimeout(resolve, 900));
    return Response.json({ now: Date.now(), ac: [{ hex: 'abcdef', lat: 45, lon: -75, seen_pos: 1 }] });
  });
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 60, demo: false,
    onState: s => {
      if (s.area?.adsbFi && s.area.regions?.length === 39 && s.ac.length === 1) full++;
      else if (full) expired++;
    } });
  try {
    await vi.advanceTimersByTimeAsync(86400000);
    expect(unexpected).toBe(0);
    expect(upstream).toBeGreaterThan(10000);
    expect(minInterval).toBeGreaterThanOrEqual(2450);
    expect(Math.min(...batches)).toBeGreaterThan(340);
    expect(full).toBeGreaterThan(1000);
    expect(expired).toBe(0);
  } finally {
    poll.stop(); _resetTraffic(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers();
  }
}, 30000);

it('keeps valid positions through idle and loading, never on demo, empty success or expiry', () => {
  const old: TrafficState = { state: 'ok', ac: [{ h: 'abcdef' } as TrafficState['ac'][number]], fetchedAt: 1000 };
  const next: TrafficState = { state: 'loading', ac: [] };
  expect(trafficHandover(old, { ...next, state: 'idle' }, 1500)).toMatchObject({ ac: old.ac, state: 'loading' });
  expect(trafficHandover(old, next, 2500).ac).toBe(old.ac);
  expect(trafficHandover(old, next, 121000)).toBe(next);
  expect(trafficHandover({ ...old, demo: true }, next, 1500)).toBe(next);
  expect(trafficHandover({ ...old, stale: true }, next, 1500)).toBe(next);
  expect(trafficHandover(old, { ...next, state: 'ok' }, 1500).ac).toEqual([]);
});

it('cannot move an aircraft back to an older overlapping report on a new sweep', async () => {
  vi.useFakeTimers();
  const area = { ...view(41, 84, -142, -52), canada: true, requestedRegions: 39 };
  const states: TrafficState[] = [];
  let n = 0;
  vi.stubGlobal('fetch', async () => {
    n++;
    const ac = n === 4 ? [{ h: 'a', lat: 48, age: 55 }] :
      n === 3 ? [{ h: 'a', lat: 49, age: 0 }] : n === 7 ? [{ h: 'a', lat: 51, age: 0 }] : [];
    return Response.json({ area, ac, fetchedAt: new Date().toISOString() });
  });
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 60,
    demo: false, onState: s => states.push(s) });
  try {
    await vi.advanceTimersByTimeAsync(151000);
    expect(states.at(-1)?.ac[0].lat).toBe(49);
    await vi.advanceTimersByTimeAsync(100000);
    expect(states.at(-1)?.ac).toEqual([]);
    await vi.advanceTimersByTimeAsync(50000);
    expect(states.at(-1)?.ac[0].lat).toBe(51);
  } finally { poll.stop(); vi.unstubAllGlobals(); vi.useRealTimers(); }
});
