import { _resetAILedger } from '../server/aiLedger';
// Server pipeline tests with a mocked network. Payload shapes follow the live responses verified on 2026-11-30
// (AWC JSON fields, CFPS {meta,data[]} with JSON-encoded NOTAM text, ECCC directory listing + citypage XML,
// ARINC plain-text D-ATIS). These are SIMULATED network tests, not live verification.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revision } from './fixtures/gdpUpdate';
import { NAT_FEED } from './fixtures/nat-feed';

// The real data/atfm.sealed.json holds NAV CANADA proprietary tables under a key the tests do not have: here it is
// replaced by an invented data set sealed with a test key.
const ATFM_TEST_KEY = Buffer.alloc(32, 9).toString('base64');
vi.mock('../data/atfm.sealed.json', async () => {
  const { createCipheriv } = await import('node:crypto');
  const data = {
    source: 'Invented manual', rateNote: 'invented', crosswind: { mats: { dry: 22, wet: 12, ref: 'M', text: ['MATS text'] }, airports: {} },
    airports: { CXXX: { name: 'Testville', appendix: 'Z', pages: '1', headers: { visual: 'V', vmc: 'M', imc: 'I', cat23: 'C' }, thresholds: { visual: { ceilFt: 3000, visSm: 5 }, vmc: { ceilFt: 1500, visSm: 3 } },
      rows: [{ id: 'DUAL', kind: 'dual', arr: '09L/09R', dep: '09L/09R', cells: { visual: '40', vmc: '36', imc: '30', cat2: 'N/A', cat3: 'N/A' }, cat23Raw: 'N/A', use: [{ a: ['09L', '09R'], d: ['09L', '09R'] }], note: 'test note' }], notes: [], winter: [] } },
    rules: {}, refs: {}, decisionFields: [], factors: ['Fog'], matrix: [{ situation: 'Over', examples: ['x'], issues: ['y'], points: ['z'] }],
    excerpts: { gs: 'Ground Stops (GS) invented excerpt' },
  };
  const iv = Buffer.alloc(12, 1), c = createCipheriv('aes-256-gcm', Buffer.from(Buffer.alloc(32, 9).toString('base64'), 'base64'), iv);
  const enc = Buffer.concat([c.update(Buffer.from(JSON.stringify(data))), c.final()]);
  return { default: { v: 1, alg: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: enc.toString('base64') } };
});

const NOW = new Date('2026-11-30T01:10:00Z');
let failHosts = new Set<string>();
let calls: string[] = [];

const CFPS_NOTAM_TEXT = JSON.stringify({
  raw: '(E7504/26 NOTAMN\nQ) CZUL/QMRLC/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) 2612010500 C) 2612091100\nD) DEC 01-04 08-09 0500-1100\nE) RWY 06R/24L CLSD.\n\nFR:\nRWY 06R/24L CLSD.)',
  english: 'RWY 06R/24L CLSD.', french: 'RWY 06R/24L CLSD.',
});
const CFPS_RSC_TEXT = JSON.stringify({ raw: '(S0920/26 NOTAMR S0873/26\nQ) CZUL/QFAXX/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) 2611292145 C) 2611300545\nE) RSC 06L 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.\n\nFR:\nRSC 06L 6/6/6 SECHE, SECHE, SECHE.)' });
const CFPS_EXPIRED = JSON.stringify({ raw: '(E7000/26 NOTAMN\nQ) CZUL/QMXLC/IV/M/A/000/999/4528N07344W005\nA) CYUL B) 2611280000 C) 2611291200\nE) TWY K CLSD.)' });

function respond(url: string): Response {
  const u = new URL(url);
  if (failHosts.has(u.hostname)) throw new TypeError('fetch failed');
  if (u.hostname === 'aviationweather.gov' && u.pathname.endsWith('/metar')) {
    return Response.json([{ icaoId: 'CYUL', rawOb: 'METAR CYUL 300000Z 14006KT 15SM FEW028 BKN170 06/05 A2989 RMK SC2AC5 SLP125', reportTime: '2026-11-30T00:00:00.000Z', obsTime: 1795996800 }]);
  }
  if (u.hostname === 'aviationweather.gov' && u.pathname.endsWith('/taf')) {
    return Response.json([{ icaoId: 'CYUL', rawTAF: 'TAF CYUL 292340Z 3000/0106 14005KT P6SM FEW030 OVC140 BECMG 3003/3005 12012KT RMK NXT FCST BY 300300Z', issueTime: '2026-11-29T23:40:00.000Z' }]);
  }
  if (u.hostname === 'plan.navcanada.ca') {
    const alpha = u.searchParams.get('alpha');
    const site = u.searchParams.get('site');
    if (alpha === 'metar') return Response.json({ meta: { now: '2026-11-30T01:01:45.525', count: { metar: 1 }, messages: [] }, data: [{ type: 'metar', pk: '813092048', location: site, startValidity: '2026-11-30T01:00:00', endValidity: null, text: 'METAR CYUL 300100Z 16007KT 15SM FEW030 BKN038 BKN180 BKN250 07/05 A2988 RMK CF1SC5AC1CI1 CF TR CI TR SLP122=', hasError: false, position: { pointReference: site, radialDistance: 0 } }] });
    if (alpha === 'taf') return Response.json({ meta: { count: { taf: 1 } }, data: [{ type: 'taf', pk: '416626063-CYUL', location: site, startValidity: '2026-11-30T00:00:00', endValidity: '2026-12-01T06:00:00', text: 'TAF CYUL 292340Z 3000/0106 14005KT P6SM FEW030 OVC140\n     BECMG 3003/3005 12012KT\n     RMK NXT FCST BY 300300Z=' }] });
    if (alpha === 'notam') return Response.json({ meta: { count: { notam: 3 } }, data: [
      { type: 'notam', pk: '1831833', location: 'CYUL', startValidity: '2026-11-29T11:59:05.978', endValidity: '2026-12-09T11:00:00', text: CFPS_NOTAM_TEXT, hasError: false },
      { type: 'notam', pk: '1832394', location: 'CYUL', startValidity: '2026-11-29T21:45:00', endValidity: '2026-11-30T05:45:00', text: CFPS_RSC_TEXT, hasError: false },
      { type: 'notam', pk: '1832500', location: 'CYQB', startValidity: '2026-11-29T21:00:00', endValidity: '2026-11-30T05:00:00', text: JSON.stringify({ raw: '(S0911/26 NOTAMN\nQ) CZUL/QFAXX/IV/NBO/A/000/999/4648N07123W005\nA) CYQB B) 2611292100 C) 2611300500\nE) RSC 06 2/2/2 ICE, ICE, ICE.)' }), hasError: false },
      { type: 'notam', pk: '1800000', location: 'CYUL', startValidity: '2026-11-28T00:00:00', endValidity: '2026-11-29T12:00:00', text: CFPS_EXPIRED, hasError: false },
    ] });
  }
  if (u.hostname === 'webdatis.arinc.net') {
    if (u.searchParams.get('sessionId') !== 'TESTSESSION') return new Response('Your session has expired. Please log in.', { status: 200 });
    if (u.searchParams.get('station') === 'CYVR') return new Response('CYYC ARR ATIS H\n0200Z\nLDG RWY 35L DEP RWY 35R.'); // simulated cross-station answer
    if (u.searchParams.get('station') !== 'CYEG') return new Response(`${u.searchParams.get('station')} ARR ATIS A\n0100Z\nLDG AND DEP RWY 06.`);
    return new Response('CYEG ARR ATIS B\n0100Z 26002KT 20SM CIG\nBKN150 BKN250 M04/M05\nA2973 APCH RNAV Z OR Y\nRWYS 02 AND 30. LDG AND\nDEP RWY 02 AND 30. INFO B', { headers: { 'content-type': 'text/plain' } });
  }
  if (u.hostname === 'www.fly.faa.gov' && u.pathname === '/aadc/api/airports') return Response.json(['KJFK', 'CYYZ', 'CYUL']);
  if (u.hostname === 'www.fly.faa.gov' && u.pathname.startsWith('/aadc/api/airports/')) {
    const id = u.pathname.split('/').pop();
    return Response.json({ name: id, totalFlightCount: '10', cancelledFlightCount: 0, dateTime: '300105', month: '11', day: '30', year: '2026', defaultAarRate: '48', control: 'No GDP', rates: ['48', '48'], fixes: ['IMEBA'],
      timeBuckets: [{ day: '30', time: '0100', counts: [{ type: 'STATUS', name: 'Arrived', count: 4 }, { type: 'STATUS', name: 'Departing', count: 6 }, { type: 'FIX', name: 'IMEBA', count: 10 }], flights: [] }] });
  }
  if (u.hostname === 'nms.aim.faa.gov' && u.pathname === '/datanat/nat.json') return Response.json(NAT_FEED);
  if (u.hostname === 'dd.weather.gc.ca' && u.pathname.endsWith('/')) {
    return new Response(`<html><a href="20261130T010052.452Z_MSC_CitypageWeather_s0000635_en.xml">x</a><a href="20261130T005052.452Z_MSC_CitypageWeather_s0000635_en.xml">y</a><a href="20261130T010052.746Z_MSC_CitypageWeather_s0000635_fr.xml">z</a></html>`);
  }
  if (u.hostname === 'dd.weather.gc.ca') {
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><siteData><license>https://dd.weather.gc.ca/doc/LICENCE_GENERAL.txt</license>
<location><name code="s0000635" lat="45.52N" lon="73.65W">Montréal</name></location><warnings>
<event type="advisory" priority="low" description="WEATHER ADVISORY" expiryTime="20261130150755" url="https://weather.gc.ca/warnings/report_e.html?qc1#1639"/>
<event type="statement" priority="low" description="SPECIAL WEATHER STATEMENT" url="https://weather.gc.ca.example.com/x"/></warnings>
<forecastGroup><dateTime name="forecastIssue" zone="UTC" UTCOffset="0"><timeStamp>20261129203000</timeStamp></dateTime>
<forecast><period textForecastName="Tonight">Sunday night</period><textSummary>Rain beginning this evening. Low plus 4.</textSummary><abbreviatedForecast><iconCode format="gif">12</iconCode><pop units="%">90</pop><textSummary>Rain</textSummary></abbreviatedForecast><temperatures><textSummary>Low plus 4.</textSummary><temperature unitType="metric" units="C" class="low">4</temperature></temperatures><winds><textSummary>Wind east 20 km/h.</textSummary><wind index="1" rank="major"><speed unitType="metric" units="km/h">20</speed><gust unitType="metric" units="km/h">40</gust><direction>E</direction><bearing units="degrees">9</bearing></wind></winds><precipitation><textSummary/><precipType start="20" end="35">rain</precipType><accumulation><name>rain</name><amount unitType="metric" units="mm">13</amount></accumulation></precipitation></forecast>
<forecast><period textForecastName="Monday">Monday</period><textSummary>Rain. High 8.</textSummary><abbreviatedForecast><pop units="%">80</pop><textSummary>Rain</textSummary></abbreviatedForecast><temperatures><temperature unitType="metric" units="C" class="high">8</temperature></temperatures></forecast>
</forecastGroup><hourlyForecastGroup><hourlyForecast dateTimeUTC="202611300200"><condition>Rain</condition><iconCode format="png">12</iconCode><temperature unitType="metric" units="C">7</temperature><lop category="High" units="%">100</lop><wind><speed unitType="metric" units="km/h">20</speed><direction windDirFull="East">E</direction><gust unitType="metric" units="km/h"/></wind></hourlyForecast></hourlyForecastGroup></siteData>`, { headers: { 'content-type': 'application/xml' } });
  }
  // FAA enroute points and navaids (invented records; 2,050 points over three pages to exercise paging)
  if (u.hostname === 'services6.arcgis.com' && /\/(DesignatedPoints|NAVAIDSystem|NavaidComponents)\/FeatureServer\/0$/.test(u.pathname)) {
    return Response.json({ editingInfo: { dataLastEditDate: Date.parse('2026-10-29T12:00:00Z') } });
  }
  if (u.hostname === 'services6.arcgis.com' && u.pathname.includes('/DesignatedPoints/')) {
    const all = Array.from({ length: 2050 }, (_, i) => ({ attributes: { IDENT: `TST${String(i).padStart(2, '0')}`.slice(0, 5) + (i >= 100 ? String.fromCharCode(65 + (i % 26)) : ''), TYPE_CODE: i % 2 ? 'WPT' : 'RPT', REPATC: i === 0 ? 'C' : 'R', COUNTRY: i === 1 ? 'Canada' : 'UNITED STATES', US_LOW: i % 3 ? 1 : 0, US_HIGH: i % 3 ? 0 : 1, AK_LOW: 0, AK_HIGH: 0, LATITUDE: '45-00-00.000N', LONGITUDE: '075-00-00.000W' }, geometry: i === 2 ? null : { x: -75 - i / 1000, y: 45 + i / 1000 } }));
    if (u.searchParams.get('returnCountOnly')) return Response.json({ count: all.length });
    const off = Number(u.searchParams.get('resultOffset') ?? 0);
    return Response.json({ features: all.slice(off, off + 1000), exceededTransferLimit: off + 1000 < all.length });
  }
  if (u.hostname === 'services6.arcgis.com' && u.pathname.includes('/NAVAIDSystem/')) {
    const all = [
      { attributes: { GLOBAL_ID: 'AAA-1', IDENT: 'TVR', CLASS_TXT: 'H-VORTACW', NAME_TXT: 'TESTVILLE', COUNTRY: 'UNITED STATES', STATUS: 'IFR', US_LOW: 1, US_HIGH: 1 }, geometry: { x: -74.5, y: 44.5 } },
      { attributes: { GLOBAL_ID: 'AAA-2', IDENT: 'TNB', CLASS_TXT: 'MHW', NAME_TXT: 'TEST BEACON', COUNTRY: 'UNITED STATES', STATUS: 'RESTRICTED', US_LOW: 1, US_HIGH: 0 }, geometry: { x: -74.6, y: 44.6 } },
      { attributes: { GLOBAL_ID: 'AAA-3', IDENT: 'TXX', CLASS_TXT: 'L-VORW/DME', NAME_TXT: 'CLOSED ONE', COUNTRY: 'UNITED STATES', STATUS: 'CLOSED', US_LOW: 1, US_HIGH: 0 }, geometry: { x: -74.7, y: 44.7 } },
    ];
    if (u.searchParams.get('returnCountOnly')) return Response.json({ count: all.length });
    return Response.json({ features: all });
  }
  if (u.hostname === 'services6.arcgis.com' && u.pathname.includes('/NavaidComponents/')) {
    const all = [
      { attributes: { NAVSYS_ID: 'AAA-1', FREQUENCY: 113.9, CHANNEL: null } }, { attributes: { NAVSYS_ID: 'AAA-1', FREQUENCY: 113.9, CHANNEL: '86X' } },
      { attributes: { NAVSYS_ID: 'AAA-2', FREQUENCY: 344, CHANNEL: null } },
    ];
    if (u.searchParams.get('returnCountOnly')) return Response.json({ count: all.length });
    return Response.json({ features: all });
  }
  if (u.hostname === 'ovp.dresel.systems' && u.pathname === '/api-na/interpreter') {
    // an invented aerodrome around the point asked: a runway, a taxiway with a holding position on it, a stand, an apron
    const m = /around:(\d+),(-?[\d.]+),(-?[\d.]+)/.exec(u.searchParams.get('data') ?? '')!, lat = Number(m[2]), lon = Number(m[3]);
    const g = (...p: Array<[number, number]>) => p.map(([x, y]) => ({ lat: lat + y / 110_540, lon: lon + x / 78_000 }));
    return Response.json({ elements: [
      { type: 'way', id: 1, nodes: [1, 2], tags: { aeroway: 'runway', ref: '09/27', width: '45' }, geometry: g([-1000, 0], [1000, 0]) },
      { type: 'way', id: 2, nodes: [3, 4, 5], tags: { aeroway: 'taxiway', ref: 'A' }, geometry: g([-1000, 200], [0, 200], [1000, 200]) },
      { type: 'way', id: 3, nodes: [6, 7, 8, 9, 6], tags: { aeroway: 'apron' }, geometry: g([0, 300], [400, 300], [400, 500], [0, 500], [0, 300]) },
      { type: 'node', id: 4, lat: lat + 200 / 110_540, lon, tags: { aeroway: 'holding_position' } },
      { type: 'node', id: 20, lat: lat + 400 / 110_540, lon: lon + 200 / 78_000, tags: { aeroway: 'parking_position', ref: '7' } },
    ] });
  }
  if (u.hostname === 'services6.arcgis.com' && u.pathname.includes('/Boundary_Airspace/')) {
    const fir = /FIR/.test(u.searchParams.get('where') ?? '');
    return Response.json({ type: 'FeatureCollection', features: [fir
      ? { type: 'Feature', properties: { IDENT: 'CZQM', NAME: 'MONCTON FIR', TYPE_CODE: 'FIR', COUNTRY: 'CANADA' }, geometry: { type: 'Polygon', coordinates: [[[-70, 44], [-60, 44], [-60, 50], [-70, 44]]] } }
      : { type: 'Feature', properties: { IDENT: 'ZBW', NAME: 'BOSTON', TYPE_CODE: 'ARTCC', LEVEL_: 'L' }, geometry: { type: 'Polygon', coordinates: [[[-73, 41], [-67, 41], [-67, 45], [-73, 41]]] } }] });
  }
  return new Response('not found', { status: 404 });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  _resetAILedger();
  failHosts = new Set();
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => { const url = String(input); calls.push(url); return respond(url); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete process.env.ARINC_SESSION_ID; delete process.env.VIGIE_PASSCODE; delete process.env.VIGIE_GDP_TIERS; });

const get = async (h: (r: Request) => Promise<Response>, path: string, init?: RequestInit) => {
  const r = await h(new Request(`http://localhost${path}`, init));
  return { status: r.status, headers: r.headers, body: await r.json() };
};

describe('/api/wx', () => {
  it('merges AWC + CFPS and keeps the newest observation by observation time (not retrieval order)', async () => {
    const { handleWx } = await import('../server/handlers');
    const r = await get(handleWx, '/api/wx?ids=CYUL&fresh=1');
    const st = r.body.stations.CYUL;
    expect(st.metarSource).toBe('cfps');
    expect(st.metar.time).toBe('2026-11-30T01:00:00.000Z');
    expect(st.recent.map((x: { source: string }) => x.source)).toEqual(['cfps', 'awc']);
    expect(st.taf.station).toBe('CYUL');
    expect(st.tafSource).toBe('cfps'); // same issue time: NAV CANADA preferred
    expect(st.alternates.some((a: { kind: string; source: string }) => a.kind === 'taf' && a.source === 'awc')).toBe(true);
    expect(r.headers.get('cache-control')).toMatch(/s-maxage=30/);
  });
  it('a failing source is reported per source while the other still serves data', async () => {
    vi.setSystemTime(new Date(NOW.getTime() + 2 * 60_000)); // CYUL cache entry (from the previous test) has expired
    failHosts.add('plan.navcanada.ca');
    const { handleWx } = await import('../server/handlers');
    const r = await get(handleWx, '/api/wx?ids=CYYZ,CYUL&fresh=1');
    const cf = r.body.sources.find((s: { source: string }) => s.source === 'cfps-wx');
    expect(cf.ok).toBe(false);
    expect(cf.error).toMatch(/fetch failed/);
    // CYYZ was never fetched successfully: nothing from CFPS. CYUL keeps CFPS's last good copy, flagged as such;
    // its observation time is the message's own time, so it cannot look newer than it is.
    expect(r.body.stations.CYYZ.metar).toBeNull();
    expect(cf.error).toMatch(/CYUL metar: upstream failed .*last good copy/);
    expect(r.body.stations.CYUL.metar.time).toBe('2026-11-30T01:00:00.000Z');
  });
  it('rejects requests without valid ids', async () => {
    const { handleWx } = await import('../server/handlers');
    expect((await get(handleWx, '/api/wx?ids=../etc')).status).toBe(400);
  });
});

describe('/api/notam', () => {
  it('parses CFPS JSON-encoded text, drops expired notices, extracts RSC', async () => {
    const { handleNotam } = await import('../server/handlers');
    const r = await get(handleNotam, '/api/notam?ids=CYUL&fresh=1');
    const ids = r.body.notams.map((n: { id: string }) => n.id);
    expect(ids).toContain('E7504/26');
    expect(ids).not.toContain('E7000/26');
    expect(r.body.removed.expired).toContain('E7000/26');
    expect(r.body.rsc.CYUL).toEqual([expect.objectContaining({ rwy: '06L', codes: '6/6/6' })]); // CYQB's RSC 06 2/2/2 is NOT attributed to CYUL
    const q = r.body.notams.find((n: { id: string }) => n.id === 'S0911/26');
    expect(q.relation).toBe('AREA');
    const e = r.body.notams.find((n: { id: string }) => n.id === 'E7504/26');
    expect(e.issued).toBe('2026-11-29T11:59:05.978Z'); // CFPS startValidity is the issue time, B) is the start
    expect(e.start).toBe('2026-12-01T05:00:00.000Z');
  });
  it('a failed refresh serves the last good copy with its ORIGINAL retrieval time (old data never looks new)', async () => {
    const { handleNotam } = await import('../server/handlers');
    const first = await get(handleNotam, '/api/notam?ids=CYUL&fresh=1');
    const t1 = first.body.perSite.CYUL.fetchedAt;
    vi.setSystemTime(new Date(NOW.getTime() + 5 * 60_000));
    failHosts.add('plan.navcanada.ca');
    const second = await get(handleNotam, '/api/notam?ids=CYUL&fresh=1');
    expect(second.body.perSite.CYUL.ok).toBe(false);
    expect(second.body.perSite.CYUL.fetchedAt).toBe(t1);
    expect(second.body.perSite.CYUL.error).toMatch(/last good copy/);
  });
});

describe('/api/atis', () => {
  it('ARINC: session id stays server-side; bulletin parsed; arrival runways from "LDG AND DEP"', async () => {
    process.env.ARINC_SESSION_ID = 'TESTSESSION';
    const { handleAtis } = await import('../server/handlers');
    const r = await get(handleAtis, '/api/atis?ids=CYEG&src=arinc,aeroview&fresh=1');
    const b = r.body.stations.CYEG.bulletins.find((x: { source: string }) => x.source === 'arinc');
    expect(b).toMatchObject({ kind: 'ARR', letter: 'B', bothRunways: ['02', '30'], broadcastTime: '2026-11-30T01:00:00.000Z' });
    expect(JSON.stringify(r.body)).not.toContain('TESTSESSION');
    expect(r.headers.get('cache-control')).toBe('private, no-store'); // licensed data never cached by a shared CDN
    expect(r.body.sources.map((s:{source:string})=>s.source)).toEqual(['aeroview','arinc','custom']);
  });
  it('ARINC: expired session is reported clearly', async () => {
    process.env.ARINC_SESSION_ID = 'OLD';
    const { handleAtis } = await import('../server/handlers');
    const r = await get(handleAtis, '/api/atis?ids=CYUL&src=arinc&fresh=1');
    expect(r.body.stations.CYUL.bulletins).toEqual([]);
    expect(r.body.stations.CYUL.notes.arinc).toMatch(/session/);
  });
  it('unconfigured sources are skipped and listed as not configured', async () => {
    const { handleAtis } = await import('../server/handlers');
    const r = await get(handleAtis, '/api/atis?ids=CYUL&src=aeroview,arinc');
    expect(r.body.sources.find((s: { source: string }) => s.source === 'aeroview').configured).toBe(false);
    expect(calls.some(c => c.includes('arinc'))).toBe(false);
  });
});

describe('/api/atis — ARINC session safety', () => {
  it('ARINC requests are strictly sequential and a cross-station answer is discarded, never shown', async () => {
    process.env.ARINC_SESSION_ID = 'TESTSESSION';
    let active = 0, maxActive = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes('arinc')) { active++; maxActive = Math.max(maxActive, active); await new Promise(r => setTimeout(r, 5)); active--; }
      return respond(url);
    }));
    const { handleAtis } = await import('../server/handlers');
    const r = await get(handleAtis, '/api/atis?ids=CYUL,CYYZ,CYVR,CYYC,CYEG&src=arinc&fresh=1');
    expect(maxActive).toBe(1);
    expect(r.body.stations.CYVR.bulletins).toEqual([]);
    expect(r.body.stations.CYVR.notes.arinc).toMatch(/bulletin for CYYC when CYVR was requested/);
    expect(r.body.stations.CYEG.bulletins[0].headerStation).toBe('CYEG');
  });
});

describe('/api/outlook', () => {
  it('picks the latest ECCC city page file and parses periods and hourly data', async () => {
    const { handleOutlook } = await import('../server/handlers');
    const r = await get(handleOutlook, '/api/outlook?ids=CYUL&fresh=1');
    const c = r.body.city.CYUL.en;
    expect(c.url).toContain('20261130T010052.452Z_MSC_CitypageWeather_s0000635_en.xml');
    expect(c.periods[0]).toMatchObject({ label: 'Tonight', tempClass: 'low', temp: 4, pop: 90 });
    expect(c.periods[0].winds[0]).toMatchObject({ speed: 20, gust: 40, dir: 'E' });
    expect(c.hourly[0]).toMatchObject({ t: '2026-11-30T02:00:00Z', cond: 'Rain', lop: 100 });
    expect(c.issued).toBe('2026-11-29T20:30:00Z');
    // each alert keeps the link of its announcement, and only a link to the weather service
    expect(c.warnings).toEqual([
      { type: 'advisory', priority: 'low', description: 'WEATHER ADVISORY', url: 'https://weather.gc.ca/warnings/report_e.html?qc1#1639' },
      { type: 'statement', priority: 'low', description: 'SPECIAL WEATHER STATEMENT', url: null },
    ]);
  });
});

describe('optional passcode', () => {
  it('locks the API, issues an HttpOnly session cookie, disables shared caching', async () => {
    process.env.VIGIE_PASSCODE = 'correct horse';
    const { handleWx, handleAuthRoute } = await import('../server/handlers');
    expect((await get(handleWx, '/api/wx?ids=CYUL')).status).toBe(401);
    const bad = await handleAuthRoute(new Request('http://localhost/api/auth', { method: 'POST', body: JSON.stringify({ passcode: 'nope' }) }));
    expect(bad.status).toBe(401);
    const ok = await handleAuthRoute(new Request('http://localhost/api/auth', { method: 'POST', body: JSON.stringify({ passcode: 'correct horse' }) }));
    const cookie = ok.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/);
    const r = await get(handleWx, '/api/wx?ids=CYUL', { headers: { cookie: cookie.split(';')[0] } });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('refuses further attempts from an address after too many wrong passcodes, without touching open sessions', async () => {
    process.env.VIGIE_PASSCODE = 'correct horse';
    const { handleWx, handleAuthRoute } = await import('../server/handlers');
    const { AUTH_LIMIT } = await import('../server/http');
    const saved = { ...AUTH_LIMIT };
    Object.assign(AUTH_LIMIT, { max: 3, delayMs: 0 });
    try {
      const attempt = (passcode: string, ip: string) => handleAuthRoute(new Request('http://localhost/api/auth', { method: 'POST', headers: { 'x-real-ip': ip }, body: JSON.stringify({ passcode }) }));
      const good = await attempt('correct horse', '203.0.113.9');
      const cookie = good.headers.get('set-cookie')!.split(';')[0];
      for (const left of [2, 1, 0]) {
        const bad = await attempt('nope', '203.0.113.7');
        expect(bad.status).toBe(401);
        expect((await bad.json()).left).toBe(left);
      }
      const blocked = await attempt('correct horse', '203.0.113.7');   // even the right one, from that address
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await blocked.json()).error).toBe('too many attempts');
      expect(blocked.headers.get('set-cookie')).toBeNull();
      expect((await attempt('correct horse', '203.0.113.8')).status).toBe(200);   // another address is not affected
      expect((await get(handleWx, '/api/wx?ids=CYUL', { headers: { cookie } })).status).toBe(200);   // nor a session already open
      // a right passcode clears the count of its address
      await attempt('nope', '203.0.113.10'); await attempt('nope', '203.0.113.10');
      expect((await attempt('correct horse', '203.0.113.10')).status).toBe(200);
      expect((await (await attempt('nope', '203.0.113.10')).json()).left).toBe(2);
    } finally { Object.assign(AUTH_LIMIT, saved); }
  });
});

describe('Demand endpoint (FAA AADC, mocked network)', () => {
  it('returns normalised demand for covered airports and says which are not covered', async () => {
    const { handleDemand } = await import('../server/handlers');
    const res = await handleDemand(new Request('http://x/api/demand?ids=CYYZ,CYYT'));
    const body = await res.json() as any;
    expect(body.coverage).toContain('CYYZ');
    expect(body.airports.CYYZ.ok).toBe(true);
    expect(body.airports.CYYZ.data.buckets[0]).toMatchObject({ start: '2026-11-30T01:00:00.000Z', total: 10 });
    expect(body.airports.CYYZ.data.updated).toBe('2026-11-30T01:05:00.000Z');
    expect(body.airports.CYYT).toMatchObject({ ok: false, covered: false });
    expect(res.headers.get('cache-control')).toMatch(/s-maxage=60/);
  });
  it('reports an upstream failure per airport without failing the request', async () => {
    failHosts.add('www.fly.faa.gov');
    const { handleDemand } = await import('../server/handlers');
    const res = await handleDemand(new Request('http://x/api/demand?ids=CYUL&fresh=1'));
    const body = await res.json() as any;
    expect(res.status).toBe(200);
    expect(body.airports.CYUL.ok).toBe(false);
  });
});

describe('Airspace endpoint (FAA Boundary_Airspace mocked + DAH Gander)', () => {
  it('FIR layer: FAA records plus Gander Oceanic and Gander Domestic from the DAH, with both sources named', async () => {
    const { handleAirspace } = await import('../server/handlers');
    const r = await get(handleAirspace, '/api/airspace?kind=FIR');
    expect(r.status).toBe(200);
    expect(r.body.data.features.map((f: any) => `${f.properties.IDENT} ${f.properties.NAME}`)).toEqual(['CZQM MONCTON FIR', 'CZQX GANDER OCEANIC FIR', 'CZQX GANDER DOMESTIC FIR']);
    expect(r.body.source).toMatch(/FAA .*Boundary_Airspace.*Gander CZQX: .*Designated Airspace Handbook/);
  });
  it('airport diagram (OpenStreetMap mocked): the fuller form when asked for (v=2), the five earlier kinds otherwise', async () => {
    const { handleAirspace } = await import('../server/handlers');
    const full = await get(handleAirspace, '/api/airspace?kind=aerodrome&v=2&icao=CXXA&lat=45&lon=-75&r=3000');
    expect(full.status).toBe(200);
    expect(full.body.v).toBe(2);
    expect([...new Set(full.body.ways.map((w: any) => w.k))].sort()).toEqual(['apron', 'hold', 'rwy', 'stand', 'twy']);
    expect(full.headers.get('cache-control')).toMatch(/s-maxage=604800/);
    expect(calls.filter(c => c.includes('ovp.dresel.systems/api-na/interpreter')).length).toBe(1);
    expect(decodeURIComponent(calls.find(c => c.includes('ovp.dresel.systems/api-na/interpreter'))!)).toContain('nwr["aeroway"](around:3000,45.00000,-75.00000)');
    // a page of an earlier version (no v): same airport, served from the copy just made, without the new kinds
    const old = await get(handleAirspace, '/api/airspace?kind=aerodrome&icao=CXXA&lat=45&lon=-75&r=3000');
    expect(old.body.v).toBeUndefined();
    expect([...new Set(old.body.ways.map((w: any) => w.k))].sort()).toEqual(['apron', 'rwy', 'twy']);
    expect(calls.filter(c => c.includes('ovp.dresel.systems/api-na/interpreter')).length).toBe(1);
    expect((await get(handleAirspace, '/api/airspace?kind=aerodrome&icao=CXXA&lat=95&lon=-75')).status).toBe(400);
  });
  it('airport diagram: a refresh asks OpenStreetMap again, ten minutes apart at the least; a made-up "fresh" does not', async () => {
    const { handleAirspace } = await import('../server/handlers');
    const url = (extra = '') => `/api/airspace?kind=aerodrome&v=2&icao=CXXB&lat=46&lon=-76&r=3000${extra}`;
    const asked = () => calls.filter(c => c.includes('ovp.dresel.systems/api-na/interpreter')).length;
    const hour = Math.floor(NOW.getTime() / 3600_000);
    await get(handleAirspace, url());
    expect(asked()).toBe(1);
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await get(handleAirspace, url('&fresh=12345'));                       // not the hour it is: the copy at hand
    expect(asked()).toBe(1);
    const fresh = await get(handleAirspace, url(`&fresh=${hour}`));
    expect(asked()).toBe(2);
    expect(fresh.headers.get('cache-control')).toMatch(/s-maxage=3600/);
    await get(handleAirspace, url(`&fresh=${hour}&x=1`));                 // again at once: the copy just made
    expect(asked()).toBe(2);
    vi.setSystemTime(new Date(NOW.getTime() + 12 * 60_000));
    await get(handleAirspace, url(`&fresh=${hour}`));
    expect(asked()).toBe(3);
  });
  it('ARTCC layer is the FAA data alone', async () => {
    const { handleAirspace } = await import('../server/handlers');
    const r = await get(handleAirspace, '/api/airspace?kind=ARTCC');
    expect(r.body.data.features.map((f: any) => f.properties.IDENT)).toEqual(['ZBW']);
    expect(r.body.source).not.toMatch(/Gander/);
  });
});

describe('Waypoints & navaids (FAA AIS mocked with invented records; sealed DAH)', () => {
  afterEach(() => { delete process.env.VIGIE_DATA_KEY; });
  it('reads every page of the charted FAA points, the navaids with their frequency, and the data date', async () => {
    const { handleAirspace } = await import('../server/handlers');
    const r = await get(handleAirspace, '/api/airspace?kind=navdata');
    expect(r.status).toBe(200);
    expect(r.body.updated).toBe('2026-10-29');
    expect(r.body.points).toHaveLength(2050);
    const [id0, , , fl0, k0] = r.body.points[0];
    expect([id0, fl0 & 2, fl0 & 4, k0]).toEqual(['TST00', 2, 4, 'f']); // high, compulsory, named fix
    expect(r.body.points[1][3] & 8).toBe(8); // Canadian point near the border
    expect(r.body.points[2].slice(1, 3)).toEqual([45, -75]); // no geometry: position read from the text fields
    expect(r.body.navaids).toEqual([
      ['TVR', 'TESTVILLE', 'VORTAC', 44.5, -74.5, 3, '113.90', '86X'],
      ['TNB', 'TEST BEACON', 'NDB', 44.6, -74.6, 1, '344', null],
    ]);
    expect(r.body.source).toMatch(/FAA .*DesignatedPoints/);
    // three pages of points: offsets 0, 1000, 2000
    const offs = calls.filter(c => c.includes('/DesignatedPoints/') && c.includes('resultOffset')).map(c => new URL(c).searchParams.get('resultOffset')).sort();
    expect(offs).toEqual(['0', '1000', '2000']);
    expect(calls.some(c => c.includes('/DesignatedPoints/') && /US_LOW%3D1\+OR\+US_HIGH%3D1/.test(c))).toBe(true);
  });
  it('DAH extract: not configured without the key, refuses a wrong key, behind the passcode, never cached', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=navdah')).body).toEqual({ configured: false });
    process.env.VIGIE_DATA_KEY = Buffer.alloc(32, 9).toString('base64');
    const r = await get(handleTiers, '/api/tiers?what=navdah');
    expect(r.body.configured).toBe(false);
    expect(r.body.error).toMatch(/could not be read/);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=navdah')).status).toBe(401);
  });
});

describe('ACC sectors (sealed, gzipped)', () => {
  afterEach(() => { delete process.env.VIGIE_DATA_KEY; delete process.env.VIGIE_PASSCODE; });
  it('not configured without the key, refuses a wrong key, behind the passcode, never cached', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=sectors')).body).toEqual({ configured: false });
    process.env.VIGIE_DATA_KEY = Buffer.alloc(32, 5).toString('base64');
    const r = await get(handleTiers, '/api/tiers?what=sectors', { headers: { 'accept-encoding': 'gzip' } });
    expect(r.body.configured).toBe(false);
    expect(r.body.error).toMatch(/sector data could not be read/);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=sectors')).status).toBe(401);
  });
});

describe('Tracks endpoint (FAA NMS NAT feed, mocked network)', () => {
  it('returns parsed NAT sets with their validity and says PACOTS has no public feed', async () => {
    const { handleTracks } = await import('../server/handlers');
    const r = await get(handleTracks, '/api/tracks');
    expect(r.status).toBe(200);
    expect(r.body.nat.map((s: any) => [s.issuer, s.tracks.length, s.validFrom])).toEqual([['CZQX', 7, '2026-11-30T01:00:00.000Z'], ['EGGX', 5, '2026-11-30T11:30:00.000Z']]);
    expect(r.body.stale).toBe(false);
    expect(r.body.pacots.available).toBe(false);
    expect(r.headers.get('cache-control')).toMatch(/s-maxage=120/);
  });
  it('serves the last good copy, marked stale, when the feed fails', async () => {
    failHosts.add('nms.aim.faa.gov');
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 60_000));
    const { handleTracks } = await import('../server/handlers');
    const r = await get(handleTracks, '/api/tracks?fresh=1');
    expect(r.status).toBe(200);
    expect(r.body.stale).toBe(true);
    expect(r.body.nat).toHaveLength(2);
  });
});

describe('GDP tiers endpoint', () => {
  it('withholds restricted updates without protection and never echoes malformed configuration', async () => {
    const { handleTiers } = await import('../server/handlers');
    try {
      vi.stubEnv('VIGIE_GDP_UPDATE', JSON.stringify(revision));
      vi.stubEnv('VERCEL_ENV', 'production');
      expect((await get(handleTiers, '/api/tiers')).body.updateError).toBe(true);
      vi.stubEnv('VERCEL_ENV', 'preview');
      expect((await get(handleTiers, '/api/tiers')).body.update).toEqual(revision);
      vi.stubEnv('VIGIE_GDP_UPDATE', 'broken-private-content');
      expect((await get(handleTiers, '/api/tiers')).body).toEqual({ configured: false, tiers: {}, updateError: true });
    } finally { vi.unstubAllEnvs(); }
  });
  it('says when no tiers are configured', async () => {
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers');
    expect(r.body).toEqual({ configured: false, tiers: {} });
  });
  it('serves tiers from the environment, never cached by the CDN', async () => {
    process.env.VIGIE_GDP_TIERS = JSON.stringify({ CYUL: [['Tier 1', 'CZY CZU']] });
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers');
    expect(r.body).toEqual({ configured: true, tiers: { CYUL: [{ name: 'Tier 1', scope: 'CZY CZU' }] } });
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('reports a malformed variable instead of failing', async () => {
    process.env.VIGIE_GDP_TIERS = '{"CYUL": 3}';
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers');
    expect(r.body.configured).toBe(false);
    expect(r.body.error).toMatch(/not valid/);
  });
  it('is behind the passcode', async () => {
    process.env.VIGIE_PASSCODE = 'correct horse';
    process.env.VIGIE_GDP_TIERS = JSON.stringify({ CYUL: [['Tier 1', 'CZY']] });
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers');
    expect(r.status).toBe(401);
  });
});

describe('NOC bedpost positions endpoint', () => {
  afterEach(() => { delete process.env.VIGIE_BEDPOST_POS; });
  it('says when none are configured', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=bedposts')).body).toEqual({ configured: false, positions: {} });
  });
  it('serves the positions from the environment (test values), never cached by the CDN', async () => {
    process.env.VIGIE_BEDPOST_POS = JSON.stringify({ boxum: { lat: 44.1, lon: -80.2 } });
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers?what=bedposts');
    expect(r.body).toEqual({ configured: true, positions: { BOXUM: { lat: 44.1, lon: -80.2 } } });
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('reports a malformed variable, and is behind the passcode', async () => {
    process.env.VIGIE_BEDPOST_POS = '{"BOXUM": {"lat": "44"}}';
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=bedposts')).body.error).toMatch(/not valid/);
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=bedposts')).status).toBe(401);
  });
});

describe('Procedures endpoint (sealed data)', () => {
  afterEach(() => { delete process.env.VIGIE_DATA_KEY; });
  it('says when the key is not set', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=procedures')).body).toEqual({ configured: false, airports: {} });
  });
  it('reports a wrong key instead of failing, never cached, behind the passcode', async () => {
    process.env.VIGIE_DATA_KEY = Buffer.alloc(32, 7).toString('base64');
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers?what=procedures');
    expect(r.body.configured).toBe(false);
    expect(r.body.error).toMatch(/could not be read/);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=procedures')).status).toBe(401);
  });
});

describe('Diagram corrections endpoint (sealed data, 1.58)', () => {
  afterEach(() => { delete process.env.VIGIE_DATA_KEY; });
  it('says when the key is not set', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=admfix')).body).toEqual({ configured: false, airports: {} });
  });
  it('reports a wrong key instead of failing, never cached, behind the passcode', async () => {
    process.env.VIGIE_DATA_KEY = Buffer.alloc(32, 7).toString('base64');
    const { handleTiers } = await import('../server/handlers');
    const r = await get(handleTiers, '/api/tiers?what=admfix');
    expect(r.body.configured).toBe(false);
    expect(r.body.airports).toEqual({});
    expect(r.body.error).toMatch(/could not be read/);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=admfix')).status).toBe(401);
  });
});

describe('FSM photo reading (/api/ocr, Anthropic API mocked)', () => {
  const post = (body: unknown) => new Request('http://localhost/api/ocr', { method: 'POST', headers: { 'x-vigie-ai':'claude','content-type': 'application/json' }, body: JSON.stringify(body) });
  it('says when the API key is not configured', async () => {
    const { handleOcr } = await import('../server/handlers');
    const r = await handleOcr(post({ image: 'AAAA', mediaType: 'image/jpeg' }));
    expect(r.status).toBe(501);
    expect((await r.json()).configured).toBe(false);
  });
  it('rejects GET, unsupported types and non-base64 input', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const { handleOcr } = await import('../server/handlers');
    expect((await handleOcr(new Request('http://localhost/api/ocr'))).status).toBe(405);
    expect((await handleOcr(post({ image: 'AAAA', mediaType: 'image/heic' }))).status).toBe(400);
    expect((await handleOcr(post({ image: '<script>', mediaType: 'image/png' }))).status).toBe(400);
    delete process.env.ANTHROPIC_API_KEY;
  });
  it('joins a transcription cut off at max_tokens, dropping the partial row, key sent server-side only', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const sent: Array<{ headers: Record<string, string>; body: any }> = [];
    const answers = [
      { content: [{ type: 'text', text: 'ACID\tDCENTR\tPGM DLY\nACA1\tCZY\t30\nACA2\tCZ' }], stop_reason: 'max_tokens' },
      { content: [{ type: 'text', text: 'ACA2\tCZU\t45\nACA3\tZNY\t60' }], stop_reason: 'end_turn' },
    ];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.anthropic.com/v1/messages');
      sent.push({ headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
      return Response.json(answers[sent.length - 1]);
    }));
    const { handleOcr } = await import('../server/handlers');
    const r = await handleOcr(post({ image: 'data:image/jpeg;base64,/9j/AAAA', mediaType: 'image/jpeg' }));
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.text).toBe('ACID\tDCENTR\tPGM DLY\nACA1\tCZY\t30\nACA2\tCZU\t45\nACA3\tZNY\t60');
    expect(j).toMatchObject({ parts: 2, complete: true });
    expect(sent[0].headers['x-api-key']).toBe('sk-test');
    expect(sent[0].body.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } });
    expect(sent[1].body.messages[0].content[1].text).toContain('ACA1\tCZY\t30');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(JSON.stringify(j)).not.toContain('sk-test');
    delete process.env.ANTHROPIC_API_KEY;
  });
  it('reports an API error', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'invalid x-api-key' } }, { status: 401 })));
    const { handleOcr } = await import('../server/handlers');
    const r = await handleOcr(post({ image: '/9j/AAAA', mediaType: 'image/jpeg' }));
    expect(r.status).toBe(502);
    expect((await r.json()).error).toBe('AI request unavailable');
    delete process.env.ANTHROPIC_API_KEY;
  });
});

describe('ATFM data and the Claude assessment (/api/tiers?what=atfm, /api/ocr?what=assess; invented data, API mocked)', () => {
  const post = (body: unknown, path = '/api/ocr?what=assess') => new Request(`http://localhost${path}`, { method: 'POST', headers: { 'x-vigie-ai':'claude','content-type': 'application/json' }, body: JSON.stringify(body) });
  afterEach(() => { delete process.env.VIGIE_DATA_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_MODEL; });
  it('serves the sealed tables only with the key, never cached, behind the passcode', async () => {
    const { handleTiers } = await import('../server/handlers');
    expect((await get(handleTiers, '/api/tiers?what=atfm')).body).toEqual({ configured: false });
    process.env.VIGIE_DATA_KEY = ATFM_TEST_KEY;
    const r = await get(handleTiers, '/api/tiers?what=atfm');
    expect(r.body.configured).toBe(true);
    expect(Object.keys(r.body.data.airports)).toEqual(['CXXX']);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    process.env.VIGIE_DATA_KEY = Buffer.alloc(32, 3).toString('base64');
    expect((await get(handleTiers, '/api/tiers?what=atfm')).body.error).toMatch(/could not be read/);
    process.env.VIGIE_PASSCODE = 'correct horse';
    expect((await get(handleTiers, '/api/tiers?what=atfm')).status).toBe(401);
  });
  it('says what is missing, and checks the request', async () => {
    const { handleOcr, _resetAssess } = await import('../server/handlers');
    _resetAssess();
    expect((await handleOcr(post({ icao: 'CXXX', check: {} }))).status).toBe(501);
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const noData = await handleOcr(post({ icao: 'CXXX', check: {} }));
    expect(noData.status).toBe(501);
    expect((await noData.json()).error).toMatch(/VIGIE_DATA_KEY/);
    process.env.VIGIE_DATA_KEY = ATFM_TEST_KEY;
    expect((await handleOcr(new Request('http://localhost/api/ocr?what=assess'))).status).toBe(405);
    expect((await handleOcr(post({ icao: 'KJFK', check: {} }))).status).toBe(400);
    expect((await handleOcr(post({ icao: 'CXXX' }))).status).toBe(400);
  });
  it('keeps capacity questions out of the shared cache and excludes the manual from free-form follow-ups', async () => {
    const { handleOcr, _resetAssess } = await import('../server/handlers');
    _resetAssess();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.VIGIE_DATA_KEY = ATFM_TEST_KEY;
    const sent: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const content = JSON.parse(String(init.body));
      sent.push(content);
      const text = 'Answer ' + sent.length;
      const stop = sent.length === 4 ? 'max_tokens' : 'end_turn';
      return new Response('data: ' + JSON.stringify({type:'content_block_delta',delta:{type:'text_delta',text}}) +
        '\n\ndata: ' + JSON.stringify({type:'message_delta',delta:{stop_reason:stop}}) + '\n');
    }));
    const base = { icao:'CXXX', lang:'fr', check:{ airport:'CXXX', hours:[{ hour:'1300Z', demand:35, fsmAar:32, planAar:30 }],
      canadianAdvisories:{ reason:'Test restriction' } } };
    const inquiry = { question:'Si le taux baisse de deux?', history:[{question:'Quand?',answer:'1300Z',at:NOW.toISOString(),role:'system'}],
      reference:{ at:NOW.toISOString(), text:'Prior brief' }, demo:false };
    expect(await (await handleOcr(post(base))).text()).toBe('Answer 1');
    for (const i of [2,3]) {
      const response = await handleOcr(post({...base,inquiry}));
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toEqual({answer:'Answer '+i, at:NOW.toISOString()});
    }
    const req = sent[1];
    expect(req.system[0].text).toContain('Canadian French');
    expect(req.system[0].text).not.toContain(inquiry.question);
    expect(JSON.stringify(req)).not.toContain('invented excerpt');
    expect(req.max_tokens).toBe(4096);
    expect(req.messages).toHaveLength(1);
    const user = req.messages[0].content.map((x:any)=>x.text).join(' ');
    for (const s of ['Prior brief','1300Z','Test restriction','planAar','Quand?',inquiry.question]) expect(user).toContain(s);
    expect(user).not.toContain('"role":"system"');
    expect((await handleOcr(post({...base,inquiry}))).status).toBe(502);
    expect(await (await handleOcr(post(base))).text()).toBe('Answer 1');
    expect(sent).toHaveLength(4);
    expect((await handleOcr(post({...base, check:{airport:'CYUL'},inquiry}))).status).toBe(400);
    process.env.VIGIE_PASSCODE = 'protected';
    expect((await handleOcr(post({...base,inquiry}))).status).toBe(401);
  });

  it('adds the manual extracts on the server, streams Claude\'s answer as text, caches it, keeps the key server-side, and limits the rate', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.VIGIE_DATA_KEY = ATFM_TEST_KEY;
    const sent: any[] = [];
    const sse = (parts: string[], stop = 'end_turn') => new Response(new ReadableStream({
      start(c) {
        const e = new TextEncoder();
        const ev = (o: unknown) => c.enqueue(e.encode(`event: x\ndata: ${JSON.stringify(o)}\n\n`));
        ev({ type: 'message_start', message: { id: 'm', usage:{ input_tokens:1500 } } });
        ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
        ev({ type: 'content_block_stop', index: 0 });
        for (const p of parts) ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: p } });
        ev({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 9 } });
        ev({ type: 'message_stop' });
        c.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.anthropic.com/v1/messages');
      sent.push({ headers: init!.headers, body: JSON.parse(String(init!.body)) });
      return sse(['## Bottom line\nNo TMI ', 'needed.']);
    }));
    const { handleOcr, _resetAssess } = await import('../server/handlers');
    _resetAssess();
    const body = { icao: 'cxxx', lang: 'fr', check: { hours: [{ hour: '1200Z', demand: 30, fsmAar: 40 }] } };
    const r = await handleOcr(post(body));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.headers.get('x-vigie-model')).toBe('claude-opus-5-5');
    expect(r.headers.get('x-vigie-cached')).toBe('0');
    expect(await r.text()).toBe('## Bottom line\nNo TMI needed.');
    const req = sent[0].body;
    expect(sent[0].headers['x-api-key']).toBe('sk-test');
    expect(req).toMatchObject({ model: 'claude-opus-5-5', stream: true, max_tokens: 16000, output_config: { effort: 'medium' } });
    expect(req.thinking).toBeUndefined();
    const system = req.system[0].text as string;
    expect(system).toContain('Testville');
    expect(system).toContain('09L/09R | dep 09L/09R | V: 40 | M: 36 | I: 30');
    expect(system).toContain('Ground Stops (GS) invented excerpt');
    expect(system).toContain('Start from the FSM AAR');
    expect(system).toContain('bring it up only if the data shows arrivals cannot be accepted');
    expect(system).toContain('Language: French');
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(req.messages[0].content).toContain('"fsmAar":40');
    await new Promise(res => setTimeout(res, 0));
    // the same check again: from the server's copy, no new call
    const again = await handleOcr(post(body));
    expect(again.headers.get('x-vigie-cached')).toBe('1');
    expect(await again.text()).toBe('## Bottom line\nNo TMI needed.');
    expect(sent).toHaveLength(1);
    // "Rewrite" asks again
    expect(await (await handleOcr(post({ ...body, fresh: true }))).text()).toContain('No TMI');
    expect(sent).toHaveLength(2);
    for (let i = 0; i < 4; i++) await (await handleOcr(post({ icao: 'CXXX', check: { n: i } }))).text();
    const limited = await handleOcr(post({ icao: 'CXXX', check: {} }));
    expect(limited.status).toBe(429);
  });
  it('says when the answer was cut off, declined or empty, and reports an API error', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.VIGIE_DATA_KEY = ATFM_TEST_KEY;
    const { handleOcr, _resetAssess } = await import('../server/handlers');
    const stream = (text: string | null, stop: string) => new Response(new ReadableStream({
      start(c) {
        const e = new TextEncoder();
        if (text) c.enqueue(e.encode(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })}\n\n`));
        c.enqueue(e.encode(`data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: stop } })}\n\n`));
        c.close();
      },
    }));
    _resetAssess();
    vi.stubGlobal('fetch', vi.fn(async () => stream(null, 'max_tokens')));
    expect(await (await handleOcr(post({ icao: 'CXXX', check: { a: 1 } }))).text()).toContain('cut off at the length limit');
    vi.stubGlobal('fetch', vi.fn(async () => stream(null, 'refusal')));
    expect(await (await handleOcr(post({ icao: 'CXXX', check: { a: 2 } }))).text()).toContain('declined');
    vi.stubGlobal('fetch', vi.fn(async () => stream(null, 'end_turn')));
    expect(await (await handleOcr(post({ icao: 'CXXX', check: { a: 3 } }))).text()).toContain('no text');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { message: 'overloaded' } }, { status: 529 })));
    const bad = await handleOcr(post({ icao: 'CXXX', check: { a: 4 } }));
    expect(bad.status).toBe(502);
    expect((await bad.json()).error).toBe('AI request unavailable');
    process.env.ANTHROPIC_ASSESS_MODEL = 'claude-sonnet-5-5';
    vi.stubGlobal('fetch', vi.fn(async (_i: string | URL, init?: RequestInit) => { expect(JSON.parse(String(init!.body)).model).toBe('claude-sonnet-5-5'); return stream('ok', 'end_turn'); }));
    const m = await handleOcr(post({ icao: 'CXXX', check: { a: 5 } }));
    expect(m.headers.get('x-vigie-model')).toBe('claude-sonnet-5-5');
    expect(await m.text()).toBe('ok');
    delete process.env.ANTHROPIC_ASSESS_MODEL;
  });
});

describe('Weather discussion by Claude (/api/ocr?what=wxdisc; invented data, network and API mocked)', () => {
  const post = (body: unknown) => new Request('http://localhost/api/ocr?what=wxdisc', { method: 'POST', headers: { 'x-vigie-ai':'claude','content-type': 'application/json' }, body: JSON.stringify(body) });
  afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });
  // Each case must exercise its own image fetches, independent of the weather source cache.
  beforeEach(() => { vi.resetModules(); });
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const frames = (prod: string, base: number) => JSON.stringify({ product: 'GFA', sub_product: prod, geography: 'GFACN99', frame_lists: [
    { id: 1, sv: '2026-11-29T18:00:00', ev: '2026-11-30T00:00:00', frames: [{ id: 10, sv: '2026-11-29T18:00:00', ev: '2026-11-30T00:00:00', images: [{ id: base + 1, created: '2026-11-29T17:30:00' }] }] },
    { id: 2, sv: '2026-11-30T00:00:00', ev: '2026-11-30T06:00:00', frames: [
      { id: 20, sv: '2026-11-30T00:00:00', ev: '2026-11-30T06:00:00', images: [{ id: base + 2, created: '2026-11-29T23:30:00' }, { id: base + 9, created: '2026-11-30T00:40:00' }] },
      { id: 21, sv: '2026-11-30T06:00:00', ev: '2026-11-30T12:00:00', images: [{ id: base + 3, created: '2026-11-29T23:30:00' }] },
      { id: 22, sv: '2026-11-30T12:00:00', ev: '2026-11-30T18:00:00', images: [{ id: base + 4, created: '2026-11-29T23:30:00' }] },
    ] },
  ] });
  const t0 = NOW.getTime() / 1000;
  const route = (sent: any[]) => vi.fn(async (input: string | URL, init?: RequestInit) => {
    const u = String(input);
    const j = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://api.anthropic.com/')) {
      sent.push({ headers: init!.headers, body: JSON.parse(String(init!.body)) });
      return new Response(`data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: '## Summary\nIFR in snow.' } })}\n\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage:{input_tokens:6000,output_tokens:24} })}\n\n`);
    }
    const id = /ids=([A-Z0-9]{4})/.exec(u)?.[1] ?? /site=([A-Z0-9]{4})/.exec(u)?.[1] ?? 'CXWD';
    if (u.includes('/api/data/metar?bbox=')) return j([
      { icaoId: 'CXWD', name: 'Testfield', lat: 45, lon: -75, rawOb: 'METAR CXWD 300100Z 04012KT 2SM -SN BKN008', obsTime: t0 - 600, fltCat: 'IFR' },
      { icaoId: 'CXNB', name: 'Nearby', lat: 45.25, lon: -75.35, rawOb: 'METAR CXNB 300000Z 30010KT 1SM SN OVC004', obsTime: t0 - 4200, fltCat: 'LIFR' },
      { icaoId: 'CXNB', name: 'Nearby', lat: 45.25, lon: -75.35, rawOb: 'METAR CXNB 300100Z 31012KT 1/2SM SN VV003', obsTime: t0 - 600, fltCat: 'LIFR' },
      { icaoId: 'CXFF', name: 'Far', lat: 46.5, lon: -75, rawOb: 'METAR CXFF 300100Z 00000KT 15SM FEW200', obsTime: t0 - 600, fltCat: 'VFR' },
    ]);
    if (u.includes('/api/data/taf?bbox=')) return j([{ icaoId: 'CXNB', name: 'Nearby', lat: 45.25, lon: -75.35, rawTAF: 'TAF CXNB 292340Z 3000/3012 31012KT 1SM SN VV005' }]);
    if (u.includes('/api/data/metar')) return j([{ icaoId: id, rawOb: `METAR ${id} 300100Z 04012KT 2SM -SN BKN008 OVC015 M03/M04 A2990`, reportTime: '2026-11-30T01:00:00Z' }]);
    if (u.includes('/api/data/taf')) return j([{ icaoId: id, rawTAF: `TAF ${id} 292340Z 3000/3024 05012KT 2SM -SN BKN008 FM301200 30015G25KT P6SM SCT030`, issueTime: '2026-11-29T23:40:00Z' }]);
    if (u.includes('/api/data/stationinfo')) return id === 'CXWE' ? new Response('busy', { status: 503 }) : j([{ icaoId: id, site: 'Testfield', lat: 45, lon: -75, elev: 100, country: 'CA' }]);
    if (u.includes('/api/data/pirep')) return j([{ rawOb: 'XWD UA /OV CXWD/TM 0040/FL060/TP DH8D/IC MOD RIME 040-060', obsTime: t0 - 1800 }]);
    if (u.includes('/api/data/isigmet')) return j([
      { rawSigmet: 'CZXX SIGMET T1 NEAR FIELD SEV ICE', validTimeFrom: t0 - 600, validTimeTo: t0 + 4 * 3600, geom: 'AREA', coords: [{ lat: 44, lon: -76 }, { lat: 44, lon: -74 }, { lat: 46, lon: -74 }, { lat: 46, lon: -76 }, { lat: 44, lon: -76 }] },
      { rawSigmet: 'CZYY SIGMET F9 FAR AWAY', validTimeFrom: t0 - 600, validTimeTo: t0 + 4 * 3600, geom: 'AREA', coords: [{ lat: 60, lon: -130 }, { lat: 60, lon: -128 }, { lat: 62, lon: -128 }, { lat: 60, lon: -130 }] },
    ]);
    if (u.includes('/api/data/airsigmet')) return j([]);
    if (u.includes('image=GFA')) return j({ meta: {}, data: [{ type: 'image', text: frames('CLDWX', 100) }, { type: 'image', text: frames('TURBC', 200) }] });
    if (u.includes('alpha=upperwind')) return j({ meta: {}, data: [{ type: 'upperwind', text: JSON.stringify(['FBCN99', 'CWAO', '2026-11-29T20:00:00+00:00', '2026-11-29T18:00:00+00:00', '2026-11-30T06:00:00+00:00', '2026-11-30T02:00:00+00:00', '2026-11-30T09:00:00+00:00', null, [[9000, 260, 45, -12, 0], [3000, 50, 25, null, 0], [6000, 990, 3, -6, 0]]]) }] });
    if (u.includes('plan.navcanada.ca/weather/api/alpha')) return j({ meta: {}, data: [] });
    if (u.includes('plan.navcanada.ca/weather/images/')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    return new Response('not found', { status: 404 });
  });

  it('checks the request', async () => {
    const { handleOcr, _resetWxDisc } = await import('../server/handlers');
    _resetWxDisc();
    const from = NOW.toISOString(), to = new Date(NOW.getTime() + 6 * 3600_000).toISOString();
    expect((await handleOcr(post({ icao: 'CXWD', from, to }))).status).toBe(501);
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect((await handleOcr(new Request('http://localhost/api/ocr?what=wxdisc'))).status).toBe(405);
    expect((await handleOcr(post({ icao: 'XX', from, to }))).status).toBe(400);
    expect((await (await handleOcr(post({ icao: 'CXWD', from: to, to: from }))).json()).error).toMatch(/after its start/);
    expect((await (await handleOcr(post({ icao: 'CXWD', from, to: new Date(NOW.getTime() + 40 * 3600_000).toISOString() }))).json()).error).toMatch(/36 h/);
  });

  it('answers weather questions directly with current evidence, rechecks on follow-up and preserves the discussion', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const sent: any[] = [];
    vi.stubGlobal('fetch',route(sent));
    const { handleOcr, _resetWxDisc } = await import('../server/handlers');
    _resetWxDisc();
    const base = { icao:'CXWD', from:NOW.toISOString(), to:new Date(NOW.getTime()+6*3600_000).toISOString(), lang:'en' };
    const inquiry = { question:'Why IFR?',history:[],demo:false };
    for (const invalid of [null, {}, {...inquiry,question:'  '}, {...inquiry,question:'x'.repeat(1001)}, {...inquiry,history:Array(4).fill({})},
      {...inquiry,reference:{text:'outdated',at:'bad'}}, {...inquiry,history:[{answer:'abc',at:'bad',question:'x'}]}]) {
      expect((await handleOcr(post({...base,inquiry:invalid}))).status).toBe(400);
    }
    expect(sent).toHaveLength(0);
    const first = await handleOcr(post({...base,inquiry}));
    expect(await first.json()).toEqual({answer:'## Summary\nIFR in snow.',at:NOW.toISOString()});
    expect(sent[0].body.system[0].text).toContain('terminal weather');
    const blocks = sent[0].body.messages[0].content;
    expect(blocks[0].text).toContain('METAR CXWD');
    expect(blocks[0].text).toContain('PERIOD TO DISCUSS');
    expect(blocks.some((b:any)=>b.type==='image')).toBe(true);
    expect(blocks.at(-1).text).toContain('Why IFR?');
    expect(await (await handleOcr(post(base))).text()).toContain('IFR in snow');
    expect((await handleOcr(post({...base,inquiry}))).status).toBe(200);
    expect(sent).toHaveLength(3);
    for (let n=0;n<3;n++) expect((await handleOcr(post({...base,inquiry}))).status).toBe(200);
    expect((await handleOcr(post({...base,inquiry}))).status).toBe(429);
    expect((await handleOcr(post(base))).headers.get('x-vigie-cached')).toBe('1');
  });

  it('gathers the sources for the period (GFA charts, SIGMET near the field, PIREP, upper winds), sends the charts to Claude, streams the discussion and caches it', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const sent: any[] = [];
    vi.stubGlobal('fetch', route(sent));
    const { handleOcr, _resetWxDisc } = await import('../server/handlers');
    _resetWxDisc();
    // 0200Z–0800Z: the 0000Z, 0600Z charts overlap it and the 1200Z one brackets it
    const body = { icao: 'cxwd', lang: 'fr', tz: 'America/Toronto', from: '2026-11-30T02:00:00Z', to: '2026-11-30T08:00:00Z', context: { arr: ['05'], dep: ['05'], runways: [{ id: '05', hdg: 52 }, { id: '23', hdg: 232 }], atis: 'CXWD ATIS INFO A', limits: { dry: 25, wet: 15, contam: 10, tail: 5 } } };
    const r = await handleOcr(post(body));
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await r.text()).toBe('## Summary\nIFR in snow.');
    const src = JSON.parse(decodeURIComponent(r.headers.get('x-vigie-sources')!)) as Array<{ k: string; label: string; ok: boolean }>;
    expect(src.find(s => s.k === 'gfa')).toMatchObject({ ok: true, label: 'GFA GFACN99 0000Z, 0600Z, 1200Z' });
    expect(src.find(s => s.k === 'sigmet')!.label).toBe('SIGMET 1');
    const req = sent[0].body;
    expect(sent[0].headers['x-api-key']).toBe('sk-test');
    expect(req.system[0].text).toContain('terminal forecast discussion for one airport and its vicinity');
    expect(req.system[0].text).toContain('for the period given as "PERIOD TO DISCUSS" only');
    expect(req.system[0].text).toContain('fronts, troughs, lows and ridges');
    expect(req.system[0].text).toContain('do not list hazards that will not occur');
    expect(req.system[0].text).toContain('## Discussion');
    expect(req.system[0].text).toContain('Language: French');
    const content = req.messages[0].content as Array<{ type: string; text?: string; source?: { media_type: string; data: string } }>;
    const txt = content[0].text!;
    expect(txt).toContain('PERIOD TO DISCUSS: 0200Z–0759Z = 2100 EST to 0259 EST local, 6 h.');
    expect(txt).toContain('METAR CXWD 300100Z');
    expect(txt).toContain('covers the whole period');
    expect(txt).toContain('CZXX SIGMET T1 NEAR FIELD');
    expect(txt).not.toContain('FAR AWAY');
    expect(txt).toContain('MOD RIME');
    expect(txt).toContain('3000 ft 050°/25 kt; 6000 ft light and variable -6°C; 9000 ft 260°/45 kt -12°C');
    expect(txt).toContain('Runways in use (ATIS): arrivals 05, departures 05');
    expect(txt).toContain('Runway wind limits used in Vigie: crosswind 25 kt dry, 15 kt wet, 10 kt contaminated; tailwind 5 kt.');
    expect(txt).toContain('- CXNB Nearby (21 NM NW, LIFR): METAR CXNB 300100Z 31012KT 1/2SM SN VV003');
    expect(txt).not.toContain('300000Z');
    expect(txt).not.toContain('CXFF');
    expect(txt).toContain('- CXNB (21 NM NW): TAF CXNB 292340Z');
    expect(src.find(s => s.k === 'area')!.label).toBe('1 nearby METAR, 1 TAF');
    const imgs = content.filter(c => c.type === 'image');
    expect(imgs).toHaveLength(6);
    expect(imgs[0].source!.media_type).toBe('image/png');
    expect(content.filter(c => c.type === 'text').map(c => c.text).join('|')).toContain('GFA GFACN99 clouds and weather — issued 0000Z, chart valid 0000Z');
    await new Promise(res => setTimeout(res, 0));
    const again = await handleOcr(post(body));
    expect(again.headers.get('x-vigie-cached')).toBe('1');
    expect(sent).toHaveLength(1);
    // only the newest image of an amended frame is read
    const imageCalls = (fetch as unknown as { mock: { calls: Array<[string]> } }).mock.calls.map(c => String(c[0])).filter(u => u.includes('/weather/images/'));
    expect(imageCalls.some(u => u.endsWith('/109.image'))).toBe(true);
    expect(imageCalls.some(u => u.endsWith('/102.image'))).toBe(false);
  });

  it('uses the airport position Vigie knows when the station look-up fails', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const sent: any[] = [];
    vi.stubGlobal('fetch', route(sent));
    const { handleOcr, _resetWxDisc } = await import('../server/handlers');
    _resetWxDisc();
    const r = await handleOcr(post({ icao: 'CXWE', from: '2026-11-30T02:00:00Z', to: '2026-11-30T05:00:00Z', context: { name: 'Other field', lat: 45.1, lon: -75.1 } }));
    expect(r.status).toBe(200);
    await r.text();
    const txt = sent[0].body.messages[0].content[0].text as string;
    expect(txt).toContain('Airport: CXWE — Other field (45.10, -75.10)');
    expect(txt).toContain('CZXX SIGMET T1 NEAR FIELD');
  });
});
