import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 11, 16, 12);
const AREA = [43.75, -79.5, 100] as const;
const AIRCRAFT = { hex: 'c0ffee', flight: 'ACA123', lat: 43.8, lon: -79.4, alt_baro: 30000, seen_pos: 2, type: 'adsb_icao' };

/** An adsb.fi answer: the provider time is part of it. */
const ok = (body: object, now = Date.now()) => Response.json({ now, ...body });

describe('adsb.fi refresh continuity (upstream mocked)', () => {
  let api: typeof import('../server/traffic');
  let calls: string[];
  let reply: (url: string) => Response;

  beforeEach(async () => {
    // Each scenario gets its own server cache as well as its own cooldown.
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.stubEnv('VIGIE_ADSB_KEY', '');
    calls = [];
    reply = () => ok({ ac: [AIRCRAFT] });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      return reply(url);
    }));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    api = await import('../server/traffic');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('waits out a 429, never passes old positions off as current, and then recovers', async () => {
    expect((await api.traffic(...AREA)).ac).toHaveLength(1);
    vi.setSystemTime(NOW + 16_000);
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': '600' } });
    const retryAt = new Date(NOW + 616_000).toISOString();
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, retryAt, error: 'adsb.fi HTTP 429' });
    // another area is held back by the same limit
    vi.setSystemTime(NOW + 50_000);
    expect(await api.traffic(51, -114, 100)).toMatchObject({ ac: [], fetchedAt: null, retryAt });
    expect(calls).toHaveLength(2);
    vi.setSystemTime(NOW + 616_001);
    reply = () => ok({ ac: [{ ...AIRCRAFT, lat: 44 }] });
    const recovered = await api.traffic(...AREA);
    expect(recovered.ac[0].lat).toBe(44);
    expect(recovered.fetchedAt).toBe(new Date(NOW + 616_001).toISOString());
    expect(recovered.retryAt).toBeUndefined();
    expect(calls).toHaveLength(3);
  });

  it('keeps the provider time of a late answer and refuses one a minute old', async () => {
    reply = () => ok({ ac: [AIRCRAFT] }, NOW - 45_000);
    expect((await api.traffic(...AREA)).fetchedAt).toBe(new Date(NOW - 45_000).toISOString());
    vi.setSystemTime(NOW + 16_000);
    reply = () => ok({ ac: [AIRCRAFT] }, NOW - 44_000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, error: 'adsb.fi request failed' });
  });

  it('pauses for at least a minute after an upstream error', async () => {
    reply = () => new Response('unavailable', { status: 503 });
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, error: 'adsb.fi HTTP 503', retryAt: new Date(NOW + 60_000).toISOString() });
    vi.setSystemTime(NOW + 30_000);
    await api.traffic(...AREA);
    expect(calls).toHaveLength(1);
  });

  it.each([null, { msg: 'backend unavailable' }, { ac: 'invalid' }, { ac: [], error: 'unavailable' }, { ac: [], msg: 'error' }])('does not treat malformed successful data as an empty area: %j', async malformed => {
    await api.traffic(...AREA);
    vi.setSystemTime(NOW + 16_000);
    reply = () => malformed ? ok(malformed) : Response.json(null);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, error: 'adsb.fi request failed' });
  });

  it('accepts a legitimate empty aircraft array as a new successful snapshot', async () => {
    await api.traffic(...AREA);
    vi.setSystemTime(NOW + 16_000);
    reply = () => ok({ ac: [], msg: 'No error' });
    const empty = await api.traffic(...AREA);
    expect(empty).toMatchObject({ ac: [], total: 0, fetchedAt: new Date(NOW + 16_000).toISOString() });
    expect(empty.error).toBeUndefined();
    expect(empty.stale).toBeUndefined();
  });

  it('honours an HTTP-date Retry-After and resumes after that time', async () => {
    const until = NOW + 180_000;
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': new Date(until).toUTCString() } });
    expect((await api.traffic(...AREA)).retryAt).toBe(new Date(until).toISOString());
    vi.setSystemTime(until - 1);
    await api.traffic(...AREA);
    expect(calls).toHaveLength(1);
    vi.setSystemTime(until + 15_000); // the paused answer itself is kept 15 s
    reply = () => ok({ ac: [AIRCRAFT] });
    expect((await api.traffic(...AREA)).ac).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it.each([undefined, 'invalid', new Date(NOW - 60_000).toUTCString()])('uses a bounded one-minute cooldown when Retry-After is missing, invalid or past: %j', async value => {
    reply = () => new Response('limited', { status: 429, headers: value === undefined ? {} : { 'retry-after': value } });
    const result = await api.traffic(...AREA);
    expect(result.retryAt).toBe(new Date(NOW + 60_000).toISOString());
    vi.setSystemTime(NOW + 59_999);
    await api.traffic(...AREA);
    expect(calls).toHaveLength(1);
    vi.setSystemTime(NOW + 75_000);
    reply = () => ok({ ac: [AIRCRAFT] });
    expect((await api.traffic(...AREA)).ac).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it('skips malformed rows and invalid coordinates without losing the valid aircraft', () => {
    const normalized = api.normalizeAdsb({ ac: [
      null, 'invalid', 123, [], { ...AIRCRAFT, lat: 91 }, { ...AIRCRAFT, lon: -181 },
      { ...AIRCRAFT, lat: NaN }, { ...AIRCRAFT, lon: Infinity }, { ...AIRCRAFT, lat: '43.8' },
      { ...AIRCRAFT, seen_pos: 61 }, AIRCRAFT, { ...AIRCRAFT, hex: '~abc123', type: 'tisb_other' },
    ] });
    expect(normalized.ac.map(x => x.h)).toEqual(['c0ffee', '~abc123']);
    expect(normalized.total).toBe(12);
  });

  it('pads for a snapped centre so radius-step boundaries do not lose edge aircraft, while respecting 250 NM', () => {
    expect(api.trafficArea(43.71, -79.62, 100)).toEqual({ lat: 43.75, lon: -79.5, r: 125 });
    expect(api.trafficArea(43.75, -79.5, 100)).toEqual({ lat: 43.75, lon: -79.5, r: 100 });
    expect(api.trafficArea(43.71, -79.62, 250).r).toBe(250);
  });
});
