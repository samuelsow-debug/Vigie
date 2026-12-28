import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { altBand, altHundreds, altLabel, demoTraffic, emergencyOf, filterTraffic, trafficTooltip, type TrafficAc } from '../shared/traffic';
import { normalizeAdsb, trafficArea, _resetTraffic } from '../server/traffic';

const ac = (o: Partial<TrafficAc>): TrafficAc => ({ h: 'abc123', c: 'TEST1', r: null, t: null, a: 30000, gs: 450, trk: 90, vr: 0, sq: '2345', em: null, lat: 44, lon: -79, age: 1, src: 'adsb_icao', ...o });

describe('adsb.fi response → compact aircraft list', () => {
  it('keeps positioned aircraft, trims callsigns, reads ground and emergencies, drops stale positions', () => {
    const n = normalizeAdsb({ ac: [
      { hex: 'C0FFEE', flight: 'ACA123  ', r: 'C-FABC', t: 'B38M', alt_baro: 35000, gs: 452.3, track: 245.6, baro_rate: -64, squawk: '2345', emergency: 'none', lat: 43.712345678, lon: -79.5, seen_pos: 1.2, type: 'adsb_icao' },
      { hex: 'c0ffef', alt_baro: 'ground', lat: 43.68, lon: -79.63, seen_pos: 3, type: 'mlat' },
      { hex: 'c0fff0', alt_baro: 9000, lat: 44, lon: -80, seen_pos: 95, type: 'adsb_icao' }, // stale: over 60 s
      { hex: 'c0fff1', alt_baro: 9000, type: 'adsb_icao' }, // no position
      { hex: 'c0fff2', alt_baro: 12000, lat: 45, lon: -75, squawk: '7700', emergency: 'general', type: 'adsb_icao' },
    ], now: 1 });
    expect(n.total).toBe(5);
    expect(n.ac.map(x => x.h)).toEqual(['c0ffee', 'c0ffef', 'c0fff2']);
    expect(n.ac[0]).toMatchObject({ c: 'ACA123', r: 'C-FABC', t: 'B38M', a: 35000, trk: 245.6, em: null, lat: 43.71235, src: 'adsb_icao' });
    expect(n.ac[1]).toMatchObject({ a: 'gnd', c: null, src: 'mlat' });
    expect(n.ac[2].em).toBe('general');
    expect(normalizeAdsb(null)).toEqual({ ac: [], total: 0 });
    expect(normalizeAdsb({ msg: 'No error' })).toEqual({ ac: [], total: 0 });
  });
  it('snaps areas so the PC and the iPad share one upstream call (centre 0.25°, radius up to 25 NM steps, 250 max)', () => {
    expect(trafficArea(43.71, -79.62, 101)).toEqual({ lat: 43.75, lon: -79.5, r: 125 });
    expect(trafficArea(43.62, -79.6, 300).r).toBe(250);
    expect(trafficArea(43.62, -79.6, 3).r).toBe(25);
  });
});

describe('a real adsb.fi answer shape (checked live on 2026-12-04: ac, msg, now, total, ctime, ptime)', () => {
  it('reads it', () => {
    const n = normalizeAdsb({ ac: [{ hex: 'c02f9b', flight: 'CFSAS   ', r: 'C-FSAS', t: 'DA40', alt_baro: 3775, gs: 124.8, track: 52.49, baro_rate: 0, squawk: '4312', emergency: 'none', seen_pos: 0.093, type: 'adsb_icao', lat: 43.7, lon: -79.5 }], msg: 'No error', now: 1796347465000, total: 1, ctime: 1796347465000, ptime: 3 });
    expect(n.ac[0]).toMatchObject({ h: 'c02f9b', c: 'CFSAS', r: 'C-FSAS', t: 'DA40', a: 3775, em: null, src: 'adsb_icao' });
  });
});

describe('bands, emergencies, filters and labels', () => {
  it('altitude bands and emergency squawks', () => {
    expect(['gnd', null, 9999, 10000, 24400, 24500].map(a => altBand(a as TrafficAc['a']))).toEqual(['gnd', 'unk', 'low', 'mid', 'mid', 'high']);
    expect([['7500', null], ['7600', null], ['7700', null], ['2345', 'nordo'], ['2345', 'lifeguard'], ['2345', null]].map(([sq, em]) => emergencyOf({ sq, em }))).toEqual(['7500', '7600', '7700', '7600', null, null]);
  });
  it('filters: FL180 split, ground hidden unless asked, an emergency always shown', () => {
    const l = [ac({ h: 'hi', a: 35000 }), ac({ h: 'lo', a: 8000 }), ac({ h: 'g', a: 'gnd' }), ac({ h: 'em', a: 'gnd', sq: '7700' }), ac({ h: 'u', a: null })];
    const ids = (o: Parameters<typeof filterTraffic>[1]) => filterTraffic(l, o).map(x => x.h);
    expect(ids({ alt: 'all', ground: false })).toEqual(['hi', 'lo', 'em', 'u']);
    expect(ids({ alt: 'all', ground: true })).toEqual(['hi', 'lo', 'g', 'em', 'u']);
    expect(ids({ alt: 'high', ground: false })).toEqual(['hi', 'em']);
    expect(ids({ alt: 'low', ground: false })).toEqual(['lo', 'em']);
  });
  it('labels: FL at 18,000 ft and above, feet below, radar-style hundreds', () => {
    expect([altLabel(35000, 'en'), altLabel(18000, 'en'), altLabel(8460, 'en'), altLabel(8500, 'fr'), altLabel('gnd', 'fr')]).toEqual(['FL350', 'FL180', '8,500 ft', '8 500 pi', 'SOL']);
    expect([altHundreds(35000), altHundreds(8500), altHundreds('gnd'), altHundreds(null)]).toEqual(['350', '085', 'GND', '']);
  });
  it('hover text: callsign, registration and type, altitude and trend, speed and track, squawk, source and age, emergency', () => {
    const t = (k: string, v?: Record<string, string | number>) => ({ 'tf.level': 'level', 'tf.track': 'track', 'tf.squawk': 'squawk', 'tf.ago': `${v?.s} s ago`, 'tf.em.7700': '7700 — emergency' } as Record<string, string>)[k] ?? k;
    const s = trafficTooltip(ac({ c: 'ACA123', r: 'C-FABC', t: 'B38M', a: 24000, vr: -1500, gs: 300, trk: 5, sq: '7700', age: 2, src: 'mlat' }), t, 'en');
    expect(s).toBe('<b>ACA123</b> <span class="muted">C-FABC · B38M</span><br>FL240 · ↓ 1,500 ft/min<br>300 kt · track 005°T<br>squawk 7700 · MLAT · 2 s ago<br><span class="ac-em-t">7700 — emergency</span>');
    expect(trafficTooltip(ac({ c: '<x>' }), t, 'en')).toContain('&lt;x&gt;');
  });
  it('demo aircraft: invented (DEMO callsigns), the same for everyone at a given time, moving with the clock', () => {
    const a = demoTraffic(Date.UTC(2026, 11, 4, 1, 20)), b = demoTraffic(Date.UTC(2026, 11, 4, 1, 20)), c = demoTraffic(Date.UTC(2026, 11, 4, 1, 25));
    expect(a).toEqual(b);
    expect(a.every(x => x.c!.startsWith('DEMO') && x.r === 'DEMO')).toBe(true);
    expect(a.filter(x => x.a === 'gnd')).toHaveLength(2);
    expect(a.filter(x => emergencyOf(x))).toHaveLength(1);
    expect(c[0].lat).not.toBe(a[0].lat);
  });
});

describe('/api/tracks?what=traffic (adsb.fi mocked)', () => {
  let calls: Array<{ url: string; key: string | null }> = [];
  let reply: () => Response;
  beforeEach(() => {
    vi.stubEnv('BLOB_STORE_ID', '');
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    _resetTraffic();
    calls = [];
    reply = () => Response.json({ ac: [{ hex: 'c0ffee', flight: 'ACA1', alt_baro: 30000, lat: 44, lon: -79, seen_pos: 1, type: 'adsb_icao' }], now: Date.now() }, { headers: { 'x-ratelimit-remaining': '987', 'x-ratelimit-limit': '1000, 1000;w=86400' } });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), key: new Headers(init?.headers).get('x-api-key') });
      return reply();
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); delete process.env.VIGIE_PASSCODE; });
  const get = async (path: string) => {
    const { handleTracks } = await import('../server/handlers');
    const pending = handleTracks(new Request(`http://localhost${path}`));
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(50000);
    const r = await pending;
    return { status: r.status, headers: r.headers, body: await r.json() };
  };

  it('asks the documented point endpoint without credentials, snapped, and answers privately', async () => {
    const r = await get('/api/tracks?what=traffic&lat=43.71&lon=-79.62&r=101');
    expect(r.status).toBe(200);
    expect(calls).toEqual([{ url: 'https://opendata.adsb.fi/api/v3/lat/43.75/lon/-79.5/dist/125', key: null }]);
    expect(r.body).toMatchObject({ configured: true, area: { lat: 43.75, lon: -79.5, r: 125 }, total: 1 });
    expect(r.body.ac[0]).toMatchObject({ h: 'c0ffee', c: 'ACA1', a: 30000 });
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('uses the entire visible box and keeps more than a point query worth of aircraft', async () => {
    const time = Math.floor(Date.now() / 1000);
    reply = () => Response.json({ time, states: Array.from({ length: 1600 }, (_, i) =>
      [(0xa00000 + i).toString(16), ' TEST1 ', 'Canada', time - 2, time, -120 + i / 32, 45, 3048, false, 100, 95, 5, null, null, '7700', false, 2]) },
      { headers: { 'x-rate-limit-remaining': '396' } });
    const path = '/api/tracks?what=traffic&lat=45&lon=-95&r=250&box=30,60,-125,-65';
    const r = await get(path);
    await get(path);
    expect(calls).toEqual([{ url: 'https://opensky-network.org/api/states/all?lamin=30&lamax=60&lomin=-125&lomax=-65', key: null }]);
    expect(r.body.area.openSky).toBe(true);
    expect(r.body.quotaLeft).toBe(396);
    expect(r.body.ac[0]).toMatchObject({ c: 'TEST1', a: 10000, gs: 194, trk: 95, vr: 984, sq: '7700', src: 'mlat' });
    expect(r.body.area.box).toBe('30,60,-125,-65');
    expect(r.body.ac).toHaveLength(1600);
    expect(r.body.truncated).toBeUndefined();
  });
  it('accepts date-line crossings and rejects malformed bounds before fetching', async () => {
    const path = '/api/tracks?what=traffic&lat=0&lon=180&r=250&box=';
    for (const box of ['-91,30,20,40', '45,40,10,20', '0,10,,20', '0,10,20,NaN']) {
      expect((await get(path + box)).status).toBe(400);
    }
    reply = () => Response.json({ time: Math.floor(Date.now() / 1000), states: null });
    await get(path + '-10,10,170,-170');
    expect(calls.map(c => c.url)).toEqual([
      'https://opensky-network.org/api/states/all?lamin=-10&lamax=10&lomin=170&lomax=180',
      'https://opensky-network.org/api/states/all?lamin=-10&lamax=10&lomin=-180&lomax=-170',
    ]);
  });
  it('covers Canadian coasts, central Canada and the Arctic in bounded batches when OpenSky fails', async () => {
    await import('../server/handlers');
    vi.useFakeTimers();
    try {
      reply = () => calls.length === 1 ? new Response(null, { status: 403 }) : Response.json({ now: Date.now(), ac: [] });
      const points: { lat: number; lon: number }[] = [];
      for (const batch of [1, 2, 3]) {
        const { body } = await get('/api/tracks?what=traffic&canada=' + batch);
        expect(body.area).toMatchObject({ canada: true, requestedRegions: 39, box: '41,84,-142,-52' });
        expect(body.area.regions).toHaveLength(13);
        points.push(...body.area.regions);
      }
      expect(calls).toHaveLength(40);
      const { distNm } = await import('../shared/navdata');
      for (const [lat, lon] of [[49, -123], [49, -97], [45, -73], [47.6, -52.7], [64, -139], [62.5, -114], [63.7, -68.5], [82.5, -62.3]]) {
        expect(points.some(p => distNm(lat, lon, p.lat, p.lon) < 250)).toBe(true);
      }
    } finally { vi.useRealTimers(); }
  });
  it('shares an adsb.fi cooldown between local and Canada requests', async () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 600000);
    const started = Date.now();
    reply = () => new Response(null, { status: 429, headers: { 'Retry-After': '300' } });
    const first = await get('/api/tracks?what=traffic&canada=2');
    const local = await get('/api/tracks?what=traffic&lat=46.5&lon=-72.5&r=75');
    expect(local.body.retryAt).toEqual(first.body.retryAt);
    expect(Date.parse(local.body.retryAt)).toBeGreaterThan(started + 295000);
    expect(calls).toHaveLength(1);
    expect(calls[0].key).toBeNull();
  });
  it('resumes a time-limited Arctic sweep at the first skipped point, then restores normal order', async () => {
    await import('../server/handlers');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 1200000);
    let slow = true;
    vi.stubGlobal('fetch', async () => {
      if (slow) await new Promise(resolve => setTimeout(resolve, 1600));
      return Response.json({ now: Date.now(), ac: [] });
    });
    const path = '/api/tracks?what=traffic&canada=3';
    const partial = (await get(path)).body.area.regions;
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.length).toBeLessThan(13);
    slow = false;
    await vi.advanceTimersByTimeAsync(90000);
    const resumed = (await get(path)).body.area.regions;
    await vi.advanceTimersByTimeAsync(90000);
    const normal = (await get(path)).body.area.regions;
    expect(normal).toHaveLength(13);
    expect(partial).toEqual(normal.slice(0, partial.length));
    expect(resumed).toEqual([...normal.slice(partial.length), ...partial]);
  });
  it('combines regional results after OpenSky denial, reuses the cache and deduplicates overlaps', async () => {
    vi.useFakeTimers();
    reply = () => calls.length === 1 ? new Response(null, { status: 403 }) : Response.json({ now: Date.now(), ac: [
      { hex: 'abc123', lat: 45, lon: -76, seen_pos: 1 },
      { hex: 'abc123', lat: 45, lon: -77, seen_pos: 30 },
      { hex: 'fff000', lat: 45, lon: -130 },
    ] });
    const r = await get('/api/tracks?what=traffic&lat=40&lon=-90&r=250&box=10,70,-120,-60');
    expect(r.body.area.regions.length).toBeGreaterThan(1);
    expect(r.body.area.regions.length).toBeLessThanOrEqual(8);
    expect(r.body.ac).toMatchObject([{ h: 'abc123', lon: -76 }]);
    const lastSample = Date.parse(r.body.fetchedAt) + (r.body.area.regions.length - 1) * 1550;
    expect(r.body.ac[0].observedAt).toBe(lastSample - 1000);
    const count = calls.length;
    await get('/api/tracks?what=traffic&lat=40&lon=-90&r=250&box=10,70,-120,-60');
    expect(calls).toHaveLength(count);
    expect(calls[1].url).toContain('/api/v3/lat/');
  });
  it('keeps distant traffic on both sides of the date line and omits failed regions', async () => {
    vi.useFakeTimers();
    reply = () => calls.length <= 2 ? new Response(null, { status: 503 }) : Response.json({ now: Date.now(), ac: [
      { hex: 'aaaaaa', lat: 0, lon: 174 }, { hex: 'bbbbbb', lat: 0, lon: -174 },
      { hex: 'cccccc', lat: 0, lon: 0 },
    ] });
    const r = await get('/api/tracks?what=traffic&lat=0&lon=180&r=250&box=-11,11,170,-170');
    expect(r.body.area.regions.length).toBe(calls.length - 2);
    expect(r.body.ac.map((x: TrafficAc) => x.h)).toEqual(['aaaaaa', 'bbbbbb']);
  });
  it('stops scheduling regions during a provider cooldown', async () => {
    reply = () => new Response(null, { status: 429, headers: { 'retry-after': '120' } });
    const path = '/api/tracks?what=traffic&lat=-30&lon=120&r=250&box=-45,-15,100,140';
    const r = await get(path);
    expect(r.body.retryAt).toBeTruthy();
    expect(r.body.fetchedAt).toBeNull();
    const count = calls.length;
    expect(count).toBeLessThanOrEqual(4);
    await get(path);
    expect(calls).toHaveLength(count);
  });
  it('respects OpenSky credit cooldown independently of local traffic', async () => {
    vi.useFakeTimers();
    reply = () => calls.at(-1)!.url.includes('opensky-network.org')
      ? new Response(null, { status: 429, headers: { 'x-rate-limit-retry-after-seconds': '1200' } })
      : Response.json({ now: Date.now(), ac: [] });
    const path = '/api/tracks?what=traffic&lat=0&lon=20&r=250&box=';
    expect((await get(path + '-8,8,12,28')).body.area.regions.length).toBeGreaterThan(0);
    await get(path + '-9,9,11,29');
    expect(calls.filter(c => c.url.includes('opensky-network.org'))).toHaveLength(1);
    expect((await get('/api/tracks?what=traffic&lat=0&lon=20&r=50')).body.area.r).toBe(50);
  });
  it('identifies production connect timeouts and backs off across different views', async () => {
    vi.useFakeTimers();
    reply = () => {
      if (calls.at(-1)?.url.includes('opensky-network.org')) {
        throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
      }
      return Response.json({ now: Date.now(), ac: [{ hex: 'abc123', lat: 51, lon: -97 }] });
    };
    const path = '/api/tracks?what=traffic&lat=50&lon=-97&r=250&box=';
    for (const box of ['42,70,-140,-52', '41,84,-142,-52']) {
      const r = await get(path + box);
      expect(r.body.area.openSkyFailure).toBe('timeout');
      expect(r.body.area.openSky).toBeUndefined();
      expect(r.body.area.regions.length).toBeGreaterThan(0);
      expect(r.body.ac).toContainEqual(expect.objectContaining({ h: 'abc123', lat: 51, lon: -97 }));
    }
    expect(calls.filter(c => c.url.includes('opensky-network.org'))).toHaveLength(1);
  });
  it('shares one upstream call for 15 s between nearby requests', async () => {
    await get('/api/tracks?what=traffic&lat=50.01&lon=-100.01&r=90');
    await get('/api/tracks?what=traffic&lat=49.99&lon=-99.99&r=80');
    expect(calls).toHaveLength(1);
  });
  it('after a 429 sends nothing until adsb.fi says, and says when', async () => {
    reply = () => new Response('quota', { status: 429, headers: { 'retry-after': '3600' } });
    const r = await get('/api/tracks?what=traffic&lat=60&lon=-110&r=50');
    expect(r.body.retryAt).toBeTruthy();
    expect(Date.parse(r.body.retryAt) - Date.now()).toBeGreaterThan(3500_000);
    const again = await get('/api/tracks?what=traffic&lat=61&lon=-111&r=50');
    expect(again.body.retryAt).toBe(r.body.retryAt);
    expect(calls).toHaveLength(1);
  });
  it('reports an upstream failure without inventing aircraft', async () => {
    reply = () => new Response('down', { status: 503 });
    const r = await get('/api/tracks?what=traffic&lat=55&lon=-120&r=50');
    expect(r.body.ac).toEqual([]);
    expect(r.body.error).toMatch(/HTTP 503/);
    expect(r.body.configured).toBe(true);
  });
  it('rejects a request without a position, and stays behind the passcode', async () => {
    expect((await get('/api/tracks?what=traffic&lat=x&lon=1')).status).toBe(400);
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get('/api/tracks?what=traffic&lat=44&lon=-79&r=50')).status).toBe(401);
  });
});

// ---------------------------------------------------------------- Flightradar24 (one aircraft on request; FR24 mocked)
import { fr24Query, zuluHhmm } from '../shared/traffic';
import { normalizeFr24, _resetFr24, FR24_PER_MIN } from '../server/fr24';

// response shape of FR24's "live flight positions full" (fields as in FR24's own SDK); values invented
const FR24_ONE = { data: [{ fr24_id: '3a1b2c3d', flight: 'TS123', callsign: 'TST123', lat: 43.9, lon: -79.2, track: 90, alt: 33000, gspeed: 440, vspeed: 0,
  squawk: '2345', timestamp: '2026-12-04T02:00:00Z', source: 'ADSB', hex: 'C0FFEE', type: 'B38M', reg: 'C-TEST', painted_as: 'TST', operating_as: 'TST',
  orig_iata: 'YYZ', orig_icao: 'CYYZ', dest_iata: 'YVR', dest_icao: 'CYVR', eta: '2026-12-04T05:45:00Z' }] };

describe('Flightradar24 helpers', () => {
  it('asks by callsign when valid, else by registration; nothing without either', () => {
    expect(fr24Query(' tst123 ', 'C-TEST')).toEqual({ callsigns: 'TST123' });
    expect(fr24Query(null, 'c-test')).toEqual({ registrations: 'C-TEST' });
    expect(fr24Query('AB', 'C-TEST')).toEqual({ registrations: 'C-TEST' });
    expect(fr24Query('TOOLONG123', null)).toBeNull();
    expect(fr24Query(null, null)).toBeNull();
  });
  it('reads the full record: flight, route by ICAO code, ETA, operator; nothing for an empty answer', () => {
    expect(normalizeFr24(FR24_ONE)).toEqual({ flight: 'TS123', callsign: 'TST123', type: 'B38M', reg: 'C-TEST', orig: 'CYYZ', dest: 'CYVR', eta: '2026-12-04T05:45:00Z', painted: 'TST', operating: 'TST', at: '2026-12-04T02:00:00Z' });
    expect(normalizeFr24({ data: [] })).toBeNull();
    expect(normalizeFr24({})).toBeNull();
    expect(zuluHhmm('2026-12-04T05:45:00Z')).toBe('0545Z');
    expect(zuluHhmm('nonsense')).toBeNull();
  });
});

describe('/api/tracks?what=fr24 (Flightradar24 mocked)', () => {
  let calls: Array<{ url: string; auth: string | null; ver: string | null }> = [];
  let reply: () => Response;
  beforeEach(() => {
    _resetFr24();
    calls = [];
    reply = () => Response.json(FR24_ONE);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      calls.push({ url: String(input), auth: h.get('authorization'), ver: h.get('accept-version') });
      return reply();
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.VIGIE_FR24_KEY; delete process.env.VIGIE_PASSCODE; });
  const get = async (path: string) => {
    const { handleTracks } = await import('../server/handlers');
    const pending = handleTracks(new Request(`http://localhost${path}`));
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(50000);
    const r = await pending;
    return { status: r.status, headers: r.headers, body: await r.json() };
  };

  it('without a key: says it is not set up and asks nothing', async () => {
    const r = await get('/api/tracks?what=fr24&cs=TST123');
    expect(r.body).toMatchObject({ configured: false, found: false, credits: 0 });
    expect(calls).toHaveLength(0);
  });
  it('asks the documented full endpoint for one aircraft, key from the server, and answers privately with the credits spent', async () => {
    process.env.VIGIE_FR24_KEY = 'FR24TESTKEY';
    const r = await get('/api/tracks?what=fr24&cs=tst123&reg=C-TEST');
    expect(calls).toEqual([{ url: 'https://fr24api.flightradar24.com/api/live/flight-positions/full?callsigns=TST123&limit=1', auth: 'Bearer FR24TESTKEY', ver: 'v1' }]);
    expect(r.body).toMatchObject({ configured: true, found: true, credits: 8, cached: false, flight: { orig: 'CYYZ', dest: 'CYVR', flight: 'TS123' } });
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('looking again is served from Vigie’s copy: no second call, no credit', async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    await get('/api/tracks?what=fr24&cs=TST123');
    const again = await get('/api/tracks?what=fr24&cs=TST123');
    expect(calls).toHaveLength(1);
    expect(again.body).toMatchObject({ found: true, cached: true, credits: 0 });
  });
  it('an empty answer: not found, 1 credit, asked again only after 2 minutes', async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    reply = () => Response.json({ data: [] });
    const r = await get('/api/tracks?what=fr24&reg=C-NONE');
    expect(calls[0].url).toContain('registrations=C-NONE');
    expect(r.body).toMatchObject({ found: false, credits: 1, error: null });
    await get('/api/tracks?what=fr24&reg=C-NONE');
    expect(calls).toHaveLength(1);
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + 121_000);
    await get('/api/tracks?what=fr24&reg=C-NONE');
    vi.useRealTimers();
    expect(calls).toHaveLength(2);
  });
  it('says in words when FR24 refuses the key, credits are used up, or there are too many requests — and keeps nothing', async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    for (const [status, re] of [[401, /refused the key/], [402, /credits used up/], [429, /too many requests/], [500, /HTTP 500/]] as const) {
      _resetFr24();
      reply = () => new Response('no', { status });
      const r = await get(`/api/tracks?what=fr24&cs=ERR${status}`);
      expect(r.body.found).toBe(false);
      expect(r.body.error).toMatch(re);
    }
    reply = () => Response.json(FR24_ONE);
    _resetFr24();
    expect((await get('/api/tracks?what=fr24&cs=TST123')).body.found).toBe(true);
  });
  it('an answer about another flight is not shown: said in words, with the credits it cost, kept 2 minutes', async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    // FR24 answered a callsign query with an unrelated flight (seen live, 2026-12-04)
    reply = () => Response.json({ data: [{ ...FR24_ONE.data[0], flight: 'OT999', callsign: 'OTH999', orig_icao: 'ESSS', dest_icao: 'GCFV', reg: 'SE-XXX' }] });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await get('/api/tracks?what=fr24&cs=TST123');
    expect(r.body).toMatchObject({ found: false, flight: null, credits: 8 });
    expect(r.body.error).toBe('Flightradar24 answered with another flight (OTH999 ESSS–GCFV); not shown');
    expect(log.mock.calls.flat().join(' ')).toContain('[fr24] 200 OTHER FLIGHT (OTH999 ESSS–GCFV) TST123');
    log.mockRestore();
    const again = await get('/api/tracks?what=fr24&cs=TST123');
    expect(calls).toHaveLength(1);
    expect(again.body).toMatchObject({ found: false, cached: true, credits: 0 });
    expect(again.body.error).toMatch(/another flight/);
  });
  it('matches the flight asked: callsign or flight number, registration without the dash', async () => {
    const { matchesQuery } = await import('../server/fr24');
    const f = normalizeFr24(FR24_ONE)!;
    expect(matchesQuery(f, { callsigns: 'TST123' })).toBe(true);
    expect(matchesQuery(f, { callsigns: 'TS123' })).toBe(true);
    expect(matchesQuery(f, { callsigns: 'TST124' })).toBe(false);
    expect(matchesQuery(f, { registrations: 'CTEST' })).toBe(true);
    expect(matchesQuery(f, { registrations: 'C-TESX' })).toBe(false);
  });
  it(`at most ${FR24_PER_MIN} lookups a minute from Vigie, whatever is clicked`, async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    for (let i = 0; i < FR24_PER_MIN; i++) await get(`/api/tracks?what=fr24&cs=TST${100 + i}`);
    const over = await get('/api/tracks?what=fr24&cs=TST999');
    expect(over.body.error).toMatch(/at most/);
    expect(calls).toHaveLength(FR24_PER_MIN);
  });
  it('needs a callsign or registration, and stays behind the passcode', async () => {
    expect((await get('/api/tracks?what=fr24')).status).toBe(400);
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get('/api/tracks?what=fr24&cs=TST123')).status).toBe(401);
  });
});

// ---------------------------------------------------------------- arrivals / departures of one airport
import { aadcArrivals, boxAround, demoFlow, flowFilter, emptyFlowSet } from '../shared/traffic';
import { normalizeFr24Light } from '../server/fr24';

describe('arrivals / departures filter', () => {
  const list = [ac({ h: 'aaa001', c: 'ARR1' }), ac({ h: 'aaa002', c: 'DEP1' }), ac({ h: 'aaa003', c: 'OTHER' }), ac({ h: 'aaa004', c: 'EMRG', sq: '7700' }), ac({ h: 'bbb005', c: null })];
  it('keeps the set by callsign or hex, keeps an emergency, shows nothing else until the set is known', () => {
    const s = emptyFlowSet(); s.ids.add('ARR1'); s.hexes.add('bbb005');
    expect(flowFilter(list, 'arr', s).map(x => x.h)).toEqual(['aaa001', 'aaa004', 'bbb005']);
    expect(flowFilter(list, 'arr', null).map(x => x.h)).toEqual(['aaa004']);
    expect(flowFilter(list, 'all', null)).toHaveLength(5);
    expect(flowFilter([ac({ c: 'arr1' })], 'arr', s)).toHaveLength(1);
  });
  it('reads the FAA arrival list into callsigns with their origin', () => {
    const s = aadcArrivals({ buckets: [{ flights: [{ acid: 'aca791', origin: 'KORD' }, { acid: '' }] }, { flights: [{ acid: 'WJA123', origin: 'CYYC' }] }, {}] });
    expect([...s.ids]).toEqual(['ACA791', 'WJA123']);
    expect(s.origin.get('ACA791')).toBe('KORD');
    expect(aadcArrivals(null).ids.size).toBe(0);
  });
  it('demonstration roles are invented and only for CYYZ and CYUL', () => {
    expect([...demoFlow('CYYZ', 'arr').ids]).toEqual(['DEMO101', 'DEMO103', 'DEMO105']);
    expect([...demoFlow('CYUL', 'dep').ids]).toContain('DEMO202');
    expect(demoFlow('CYQM', 'arr').ids.size).toBe(0);
  });
  it('a box of about 200 NM around the airport, in FR24 order north,south,west,east', () => {
    const [n, s, w, e] = boxAround(43.68, -79.63).split(',').map(Number);
    expect(n).toBeCloseTo(47.01, 2); expect(s).toBeCloseTo(40.35, 2);
    expect(e - w).toBeGreaterThan(8.5); expect((w + e) / 2).toBeCloseTo(-79.63, 1);
  });
  it('FR24 light records → hex (lower case) and callsign', () => {
    expect(normalizeFr24Light({ data: [{ hex: 'C0FFEE', callsign: 'tst1' }, { hex: null, callsign: null }, { callsign: 'X2' }] })).toEqual([{ h: 'c0ffee', c: 'TST1' }, { h: null, c: 'X2' }]);
    expect(normalizeFr24Light({})).toEqual([]);
  });
});

describe('/api/tracks?what=fr24ap (Flightradar24 mocked)', () => {
  let calls: string[] = [];
  let reply: () => Response;
  beforeEach(() => {
    _resetFr24(); calls = [];
    reply = () => Response.json({ data: [{ hex: 'C0FFEE', callsign: 'TST1' }, { hex: 'C0FFEF', callsign: 'TST2' }] });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => { calls.push(String(input)); return reply(); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.VIGIE_FR24_KEY; });
  const get = async (path: string) => {
    const { handleTracks } = await import('../server/handlers');
    const pending = handleTracks(new Request(`http://localhost${path}`));
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(50000);
    const r = await pending;
    return { status: r.status, body: await r.json() };
  };
  it('asks light positions around the airport, outbound, capped at 50; 6 credits per aircraft; then 60 s free', async () => {
    process.env.VIGIE_FR24_KEY = 'K';
    const r = await get('/api/tracks?what=fr24ap&ap=cyyz&dir=out&b=47.01,40.35,-84.24,-75.02');
    expect(calls).toEqual(['https://fr24api.flightradar24.com/api/live/flight-positions/light?bounds=47.01%2C40.35%2C-84.24%2C-75.02&airports=outbound%3ACYYZ&limit=50']);
    expect(r.body).toMatchObject({ configured: true, ap: 'CYYZ', dir: 'out', credits: 12, capped: false, limit: 50, ac: [{ h: 'c0ffee', c: 'TST1' }, { h: 'c0ffef', c: 'TST2' }] });
    const again = await get('/api/tracks?what=fr24ap&ap=CYYZ&dir=out&b=47.01,40.35,-84.24,-75.02');
    expect(calls).toHaveLength(1);
    expect(again.body).toMatchObject({ cached: true, credits: 0 });
    await get('/api/tracks?what=fr24ap&ap=CYYZ&dir=in&b=47.01,40.35,-84.24,-75.02');
    expect(calls[1]).toContain('airports=inbound%3ACYYZ');
  });
  it('none found: 1 credit; refused: in words; no key: asks nothing; bad request: 400', async () => {
    expect((await get('/api/tracks?what=fr24ap&ap=CYYZ&dir=out&b=47,40,-84,-75')).body).toMatchObject({ configured: false, ac: [] });
    expect(calls).toHaveLength(0);
    process.env.VIGIE_FR24_KEY = 'K';
    reply = () => Response.json({ data: [] });
    expect((await get('/api/tracks?what=fr24ap&ap=CYUL&dir=out&b=47,44,-76,-71')).body).toMatchObject({ ac: [], credits: 1 });
    reply = () => new Response('x', { status: 402 });
    expect((await get('/api/tracks?what=fr24ap&ap=CYVR&dir=in&b=51,47,-125,-121')).body.error).toMatch(/credits used up/);
    for (const q of ['ap=CYYZ&dir=up&b=1,0,0,1', 'ap=YYZ&dir=in&b=1,0,0,1', 'ap=CYYZ&dir=in&b=0,1,0,1', 'ap=CYYZ&dir=in&b=x']) expect((await get(`/api/tracks?what=fr24ap&${q}`)).status).toBe(400);
  });
});

// ---------------------------------------------------------------- roles (colours) and history trails (1.46)
import { mergeFlowSets, roleAirport, roleOf, showFilter, TrailStore, trailPieces, fadeThirds, TRAIL_KEEP_MS } from '../shared/traffic';

describe('arrival / departure roles from confirmed sets only', () => {
  const arr = emptyFlowSet(); arr.ids.add('ARR1'); arr.hexes.add('bbb005');
  const dep = emptyFlowSet(); dep.ids.add('DEP1'); dep.ids.add('ARR1');
  const list = [ac({ h: 'aaa001', c: 'ARR1' }), ac({ h: 'aaa002', c: 'DEP1' }), ac({ h: 'aaa003', c: 'OTHER' }), ac({ h: 'aaa004', c: 'EMRG', sq: '7700' }), ac({ h: 'bbb005', c: null })];
  it('an aircraft is an arrival or a departure only when a set says so (arrival first); otherwise unknown', () => {
    expect(list.map(x => roleOf(x, { arr, dep }))).toEqual(['arr', 'dep', null, null, 'arr']);
    expect(roleOf(list[1], { arr: null, dep: null })).toBeNull();
    expect(roleOf(ac({ c: 'dep1' }), { arr: null, dep })).toBe('dep');
  });
  it('show all / arrivals / departures / both; an emergency always stays; nothing until a set is known', () => {
    const hx = (show: 'all' | 'arr' | 'dep' | 'both', s: Parameters<typeof showFilter>[2] = { arr, dep }) => showFilter(list, show, s).map(x => x.h);
    expect(hx('all')).toHaveLength(5);
    expect(hx('arr')).toEqual(['aaa001', 'aaa004', 'bbb005']);
    expect(hx('dep')).toEqual(['aaa002', 'aaa004']);
    expect(hx('both')).toEqual(['aaa001', 'aaa002', 'aaa004', 'bbb005']);
    expect(hx('both', { arr: null, dep: null })).toEqual(['aaa004']);
  });
  it('merges the sets of several airports and remembers each aircraft’s airport', () => {
    const a = emptyFlowSet(); a.ids.add('X1'); a.origin.set('X1', 'KORD');
    const b = emptyFlowSet(); b.ids.add('Y1'); b.hexes.add('ccc001');
    const m = mergeFlowSets([{ ap: 'AAAA', set: a }, { ap: 'BBBB', set: b }]);
    expect([...m.ids]).toEqual(['X1', 'Y1']);
    expect(m.origin.get('X1')).toBe('KORD');
    expect(roleAirport(ac({ c: 'X1' }), m)).toBe('AAAA');
    expect(roleAirport(ac({ c: null, h: 'CCC001' }), m)).toBe('BBBB');
    expect(roleAirport(ac({ c: 'Z9', h: 'ddd001' }), m)).toBeNull();
    expect(roleAirport(ac({ c: 'X1' }), null)).toBeNull();
  });
});

describe('history trails built from the live refreshes', () => {
  const T0 = Date.UTC(2026, 0, 1, 12);
  const at = (min: number) => T0 + min * 60_000;
  it('records one point per refresh at the time it was received, skips repeats and keeps 10 minutes', () => {
    const s = new TrailStore();
    s.add([ac({ h: 'AAA001', lat: 44, lon: -79, age: 2 })], at(0));
    s.add([ac({ h: 'aaa001', lat: 44, lon: -79, age: 2 })], at(0)); // same report again
    s.add([ac({ h: 'aaa001', lat: 44.1, lon: -79, age: 0 })], at(1));
    s.add([ac({ h: 'aaa001', lat: 44.1, lon: -79, age: 0 })], at(2)); // not moved: one point, time updated
    expect(s.get('aaa001')).toEqual([{ t: at(0) - 2000, lat: 44, lon: -79, a: 30000 }, { t: at(2), lat: 44.1, lon: -79, a: 30000 }]);
    s.add([ac({ h: 'bbb001', lat: 45, lon: -75 })], at(2) + TRAIL_KEEP_MS + 1);
    expect(s.get('aaa001')).toEqual([]); // older than 10 minutes: gone
    expect(s.size).toBe(1);
    s.clear(); expect(s.size).toBe(0);
  });
  it('draws only the chosen window, ending at the current position, split where the feed lost the aircraft', () => {
    const pts = [0, 1, 2, 3, 7, 8, 9].map(m => ({ t: at(m), lat: 44 + m / 100, lon: -79 }));
    const two = trailPieces(pts, 2 * 60_000, at(9));
    expect(two).toHaveLength(1);
    expect(two[0].map(p => p.t)).toEqual([at(7), at(8), at(9)]);
    const ten = trailPieces(pts, 10 * 60_000, at(9), { lat: 44.2, lon: -79 });
    expect(ten.map(p => p.length)).toEqual([4, 4]); // 0-3, then 7-9 + current position
    expect(ten[1][3]).toEqual({ t: at(9), lat: 44.2, lon: -79 });
    expect(trailPieces([pts[0]], 10 * 60_000, at(0))).toEqual([]); // a single point is not a trail
  });
  it('fades by thirds of the window, oldest first', () => {
    const piece = [0, 1, 2, 3, 4, 5].map(m => ({ t: at(m), lat: 44 + m / 100, lon: -79 }));
    const f = fadeThirds(piece, 6 * 60_000, at(6));
    expect(f.map(x => x.band)).toEqual([0, 1, 2]);
    expect(f.map(x => x.ll.length)).toEqual([2, 3, 3]); // segments share their joining point
    expect(f[0].ll[0]).toEqual([44, -79]);
    expect(f[2].ll[f[2].ll.length - 1]).toEqual([44.05, -79]);
  });
});

import { demoPast } from '../shared/traffic';

describe('observed aircraft history', () => {
  const NOW = Date.UTC(2026, 11, 6, 2, 10);
  it('uses per-aircraft times across overlapping national batches and splits long gaps', () => {
    const store = new TrailStore();
    const latest = ac({ lat: 47, observedAt: NOW });
    for (const x of [ac({ lat: 46, observedAt: NOW - 240000 }), latest, latest, ac({ lat: 45, observedAt: NOW - 260000 })])
      store.add([x], NOW);
    expect(store.get(latest.h)).toHaveLength(2);
    expect(trailPieces(store.get(latest.h), 300000, NOW, latest)).toHaveLength(1);
    const afterGap = ac({ lat: 50, observedAt: NOW + 325000 });
    store.add([afterGap], NOW + 325000);
    expect(trailPieces(store.get(latest.h), 300000, NOW + 325000, afterGap)).toEqual([]);
  });
  it('the demonstration past is invented from the demo circles, one point a refresh, airborne only', () => {
    const m = demoPast(NOW, 30_000);
    expect(m.size).toBe(10);
    const a = m.get('d00000')!;
    expect(a).toHaveLength(20);
    expect(a[a.length - 1].t).toBe(NOW - 30_000 - 2000);
    const cur = demoTraffic(NOW - 30_000).find(x => x.h === 'd00000')!;
    expect(a[a.length - 1]).toMatchObject({ lat: cur.lat, lon: cur.lon });
  });
});

