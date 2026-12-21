import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 11, 16, 12);
const AREA = [43.75, -79.5, 100] as const;
const AIRCRAFT = { hex: 'c0ffee', flight: 'ACA123', lat: 43.8, lon: -79.4, alt_baro: 30000, seen_pos: 2, type: 'adsb_icao' };

describe('adsb.lol refresh continuity (upstream mocked)', () => {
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
    reply = () => Response.json({ ac: [AIRCRAFT] });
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

  it('keeps last-good positions through a 429 cooldown, expires them after 120 seconds and then recovers', async () => {
    const first = await api.traffic(...AREA);
    vi.setSystemTime(NOW + 16_000);
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': '600' } });
    const limited = await api.traffic(...AREA);
    const retryAt = new Date(NOW + 616_000).toISOString();
    expect(limited).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, retryAt });
    expect(limited.error).toMatch(/rate limit/);

    vi.setSystemTime(NOW + 50_000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, retryAt });
    expect(calls).toHaveLength(2);
    // Cached positions from another region cannot be substituted for a newly requested area.
    expect(await api.traffic(51, -114, 100)).toMatchObject({ ac: [], fetchedAt: null, retryAt });
    expect(calls).toHaveLength(2);

    vi.setSystemTime(NOW + 120_001);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, retryAt });
    expect(calls).toHaveLength(2);

    vi.setSystemTime(NOW + 616_001);
    reply = () => Response.json({ ac: [{ ...AIRCRAFT, lat: 44 }] });
    const recovered = await api.traffic(...AREA);
    expect(recovered.ac[0].lat).toBe(44);
    expect(recovered.fetchedAt).toBe(new Date(NOW + 616_001).toISOString());
    expect(recovered.retryAt).toBeUndefined();
    expect(recovered.stale).toBeUndefined();
    expect(calls).toHaveLength(3);
  });

  it('expires two minutes after the provider snapshot even when received 45 seconds late', async () => {
    reply = () => Response.json({ now: (NOW - 45000) / 1000, ac: [AIRCRAFT] });
    expect((await api.traffic(...AREA)).ac).toHaveLength(1);
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': '600' } });
    vi.setSystemTime(NOW + 74999);
    expect((await api.traffic(...AREA)).ac).toHaveLength(1);
    vi.setSystemTime(NOW + 75000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null });
    expect(calls).toHaveLength(2);
  });

  it('a trace rate limit marks cached traffic stale without erasing it or making more upstream calls', async () => {
    const first = await api.traffic(...AREA);
    vi.setSystemTime(NOW + 1000);
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': '300' } });
    const traces = await api.traces(['c0ffee']);
    expect(traces.retryAt).toBe(new Date(NOW + 301_000).toISOString());
    // This copy is still within the normal 15-second TTL, but the feed is now paused.
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, retryAt: traces.retryAt });
    vi.setSystemTime(NOW + 20_000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, retryAt: traces.retryAt });
    expect(calls).toHaveLength(2);
  });

  it('retains the original snapshot timestamp on an upstream error and never extends its 120-second lifetime', async () => {
    const first = await api.traffic(...AREA);
    reply = () => new Response('unavailable', { status: 503 });
    vi.setSystemTime(NOW + 30_000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, error: 'adsb.lol: HTTP 503' });
    vi.setSystemTime(NOW + 119_000);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true });
    vi.setSystemTime(NOW + 120_001);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, error: 'adsb.lol: HTTP 503' });
  });

  it('expires last-good data even if a slow failure crosses the age limit while in flight', async () => {
    await api.traffic(...AREA);
    vi.setSystemTime(NOW + 119_000);
    reply = () => {
      vi.setSystemTime(NOW + 127_000);
      return new Response('unavailable', { status: 503 });
    };
    expect(await api.traffic(...AREA)).toMatchObject({ ac: [], fetchedAt: null, error: 'adsb.lol: HTTP 503' });
  });

  it.each([null, { msg: 'backend unavailable' }, { ac: 'invalid' }, { ac: [], error: 'unavailable' }, { ac: [], msg: 'error' }])('does not treat malformed successful data as an empty area: %j', async malformed => {
    const first = await api.traffic(...AREA);
    vi.setSystemTime(NOW + 16_000);
    reply = () => Response.json(malformed);
    expect(await api.traffic(...AREA)).toMatchObject({ ac: first.ac, fetchedAt: first.fetchedAt, stale: true, error: 'adsb.lol: invalid aircraft response' });
  });

  it('accepts a legitimate empty aircraft array as a new successful snapshot', async () => {
    await api.traffic(...AREA);
    vi.setSystemTime(NOW + 16_000);
    reply = () => Response.json({ ac: [], msg: 'No error' });
    const empty = await api.traffic(...AREA);
    expect(empty).toMatchObject({ ac: [], total: 0, fetchedAt: new Date(NOW + 16_000).toISOString() });
    expect(empty.error).toBeUndefined();
    expect(empty.stale).toBeUndefined();
  });

  it('accepts the alternate aircraft array and leaves missing quota information unknown', async () => {
    reply = () => Response.json({ aircraft: [AIRCRAFT] });
    const result = await api.traffic(...AREA);
    expect(result.ac[0]).toMatchObject({ h: 'c0ffee', lat: 43.8 });
    expect(result.quotaLeft).toBeNull();
  });

  it.each(['', 'invalid', '-1'])('does not display an invalid remaining quota header as zero: %j', async value => {
    reply = () => Response.json({ ac: [AIRCRAFT] }, { headers: { 'x-ratelimit-remaining': value } });
    expect((await api.traffic(...AREA)).quotaLeft).toBeNull();
  });

  it('keeps a reported remaining quota of zero', async () => {
    reply = () => Response.json({ ac: [AIRCRAFT] }, { headers: { 'x-ratelimit-remaining': '0' } });
    expect((await api.traffic(...AREA)).quotaLeft).toBe(0);
  });

  it('honours an HTTP-date Retry-After and resumes after that time', async () => {
    const until = NOW + 180_000;
    reply = () => new Response('limited', { status: 429, headers: { 'retry-after': new Date(until).toUTCString() } });
    expect((await api.traffic(...AREA)).retryAt).toBe(new Date(until).toISOString());
    vi.setSystemTime(until - 1);
    await api.traffic(...AREA);
    expect(calls).toHaveLength(1);
    vi.setSystemTime(until + 1);
    reply = () => Response.json({ ac: [AIRCRAFT] });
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
    vi.setSystemTime(NOW + 60_001);
    reply = () => Response.json({ ac: [AIRCRAFT] });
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
