import { describe, expect, it, vi } from 'vitest';
import { viewArea, startTrafficPolling, type TrafficState } from '../src/views/MapTraffic';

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
  vi.stubGlobal('fetch', async () => Response.json({ ac: [], fetchedAt: null, error: 'adsb.lol: HTTP 401',
    area: { ...area, regions: [], openSkyStatus: 403 } }));
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 30, demo: false,
    onState: state => states.push(state) });
  try {
    await vi.waitFor(() => expect(states.at(-1)?.state).toBe('error'));
    expect(states.at(-1)).toMatchObject({ capped: false, area: { box: area.box, openSkyStatus: 403 } });
  } finally { poll.stop(); vi.unstubAllGlobals(); }
});

it('merges Canadian batches without refetching on pan and expires the snapshot', async () => {
  vi.useFakeTimers();
  const area = { ...view(41, 84, -142, -52), canada: true };
  const states: TrafficState[] = [];
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url);
    const n = requests.length;
    return Response.json({ area: { ...area, requestedRegions: 3, regions: [{ lat: n, lon: -97, r: 250 }] },
      fetchedAt: new Date().toISOString(), ac: [{ h: 'abcdef', lat: n }, { h: 'c0000' + n }] });
  });
  const poll = startTrafficPolling({ area: () => area, visible: () => true, everySec: 30, demo: false,
    onState: state => states.push(state) });
  try {
    await vi.advanceTimersByTimeAsync(500);
    poll.move();
    poll.visibility();
    await vi.advanceTimersByTimeAsync(121000);
    expect(requests.map(url => new URL(url, 'https://example.org').searchParams.get('canada'))).toEqual(['1', '2', '3']);
    expect(states.at(-1)?.ac).toHaveLength(4);
    expect(states.at(-1)?.ac[0].lat).toBe(3);
    expect(states.at(-1)?.area?.regions).toHaveLength(3);
    expect(states.at(-1)?.scanning).toBe(false);
    await vi.advanceTimersByTimeAsync(180000);
    expect(states.at(-1)).toMatchObject({ stale: true, ac: [] });
    expect(requests).toHaveLength(3);
  } finally { poll.stop(); vi.unstubAllGlobals(); vi.useRealTimers(); }
});
