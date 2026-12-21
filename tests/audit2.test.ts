// Priority 2 and 3 findings of the independent audit (December 2026).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';
import { parseAtis } from '../shared/atis';
import { runwayClosures, aerodromeClosure, parseNotam } from '../shared/notam';
import { closedMinutes, hourWeather, runCheck, type AtfmData } from '../shared/capacity';
import { modelGdp, parseScope, type GdpParams } from '../shared/gdp';
import { parseAadc } from '../shared/aadc';
import { briefingWeatherPeriods } from '../shared/weatherBriefing';
import { categorize } from '../shared/flightcat';
import { emergencyOf, emptyFlowSet, priorityOf, roleOf, type TrafficAc } from '../shared/traffic';
import { normalizeAdsb, MAX_AC } from '../server/traffic';
import { guard, handleAuth, sessionToken } from '../server/http';
import { handleTiers, handleTracks } from '../server/handlers';
import { _resetFr24Budget, reserveFr24, settleFr24 } from '../server/fr24Budget';
import { buildAirportView } from '../src/derive';
import { nearSpan } from '../src/shift/impact';

const REF = new Date('2026-12-20T15:00:00Z');
const at = (s: string) => Date.parse(`2026-12-${s.slice(0, 2)}T${s.slice(2, 4)}:${s.slice(4)}:00Z`);
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('METAR and TAF', () => {
  it('gives no category when neither visibility nor ceiling is reported', () => {
    const m = parseMetar('METAR CYFB 201500Z AUTO 00000KT ////SM FG VV/// M10/M10 A2990', REF)!;
    expect(m.cat).toMatchObject({ cat: null, partial: true });
    expect(parseMetar('METAR CYFB 201500Z 00000KT P6SM BKN/// M10/M10 A2990', REF)!.cat).toMatchObject({ cat: 'VFR', partial: true });
  });
  it('reads CCA / CCB as corrections, before or after the time', () => {
    for (const s of ['METAR CCA CYOW 201500Z', 'METAR CYOW 201500Z CCB']) expect(parseMetar(`${s} 27010KT 15SM SKC M05/M10 A3000`, REF)).toMatchObject({ station: 'CYOW', cor: true, cat: { cat: 'VFR' } });
  });
  it('never reads a cancelled TAF as a clear forecast', () => {
    const t = parseTaf('TAF AMD CYOW 201530Z 2015/2112 CNL', REF)!;
    expect(t).toMatchObject({ cancelled: true, prevailing: [], groups: [] });
  });
  it('SKC, NSC or CLR in a change group removes the earlier ceiling', () => {
    for (const g of ['BECMG 2014/2016 P6SM NSW SKC', 'BECMG 2014/2016 P6SM NSW NSC', 'FM201600 27010KT P6SM SKC', 'FM201600 27010KT P6SM CLR']) {
      const last = parseTaf(`TAF CYOW 201140Z 2012/2112 00000KT 1/4SM FG VV001 ${g}`, REF)!.prevailing.at(-1)!;
      expect([last.cat.cat, last.cond.ceilingFt], g).toEqual(['VFR', null]);
    }
    expect(parseTaf('TAF CYOW 201140Z 2012/2112 00000KT 1/4SM FG VV001 BECMG 2014/2016 P6SM NSW', REF)!.prevailing.at(-1)!.cat.cat).toBe('LIFR');
  });
  it('keeps the low-level wind shear of a TAF', () => {
    const t = parseTaf('TAF CYOW 201140Z 2012/2112 09010KT P6SM BKN040 WS015/27045KT FM201800 27015KT P6SM SKC', REF)!;
    expect(t.prevailing[0].cond.shear).toBe('WS015/27045KT');
    expect(t.prevailing[1].cond.shear).toBeUndefined();
  });
});

describe('BECMG', () => {
  const taf = parseTaf('TAF CYOW 201140Z 2012/2112 00000KT 1/4SM FG VV001 BECMG 2014/2016 27010KT P6SM NSW SKC', REF)!;
  const THR = { visual: { ceilFt: 3000, visSm: 5 }, vmc: { ceilFt: 1500, visSm: 3 } };
  it('the briefing keeps the fog when it opens inside the change', () => {
    const p = briefingWeatherPeriods(taf, at('201410'), at('201800'));
    expect(p.some(x => x.kind === 'prevailing' && x.to === at('201600') && categorize(x.cond).cat === 'LIFR')).toBe(true);
    expect(p.some(x => x.kind === 'transition' && categorize(x.cond).cat === 'VFR')).toBe(true);
    expect(briefingWeatherPeriods(taf, at('201600'), at('201800')).every(x => categorize(x.cond).cat === 'VFR')).toBe(true);
  });
  it('capacity takes the worse end until the change is over', () => {
    const cat = (h: string) => hourWeather({ metar: null, metarFresh: false, taf, rvrFt: null }, at(h), at('201000'), THR).cat;
    expect(cat('201500')).toBe(cat('201300'));
    expect(cat('201600')).toBe('visual');
  });
});

describe('ATIS', () => {
  const p = (x: string) => parseAtis(`CYUL ARR ATIS INFO A 1500Z. ${x}`, { source: 'arinc', station: 'CYUL', ref: REF });
  it('reads "ARRIVALS EXPECT RWY"', () => expect(p('ARRIVALS EXPECT RWY 08L.').arrRunways).toEqual(['08L']));
  it('reads an ILS CAT II approach given to arrivals, not equipment notes', () => {
    expect(p('EXPECT ILS CAT II RWY 06L.').cat23.reported).toBe(true);
    for (const s of ['ILS CAT II RWY 06L NOT AVBL.', 'ILS CAT II RWY 06L U/S.', 'CAT II HOLDING POSITION RWY 06L.', 'APPROACH LIGHTS CAT II RWY 06L U/S.']) expect(p(s).cat23.reported, s).toBe(false);
  });
  it('low visibility procedures: only when stated in effect, apart from CAT II', () => {
    expect(p('LOW VISIBILITY PROCEDURES IN EFFECT.')).toMatchObject({ lvp: true, cat23: { reported: false } });
    for (const s of ['LOW VISIBILITY PROCEDURES NOT IN EFFECT.', 'LOW VISIBILITY PROCEDURES NO LONGER IN EFFECT.', 'LVP TERMINATED.']) expect(p(s).lvp, s).toBeUndefined();
  });
});

describe('NOTAM', () => {
  it('keeps "F) " inside the text, and still reads real vertical limits', () => {
    const n = (e: string) => parseNotam(`(A1001/26 NOTAMN\nQ) CZUL/QMXLC/IV/M/A/000/999/4528N07344W005\nA) CYUL B) 2612201000 C) 2612211000\nE) ${e})`, { queriedFor: 'CYUL', source: 't' })!;
    expect(n('TWY A CLSD (SEE NOTE F) RWY 06L/24R CLSD').text).toContain('RWY 06L/24R CLSD');
    expect(n('DRONE ACT\nF) SFC G) 400FT AGL')).toMatchObject({ text: 'DRONE ACT', lower: 'SFC' });
  });
  it('distinguishes restrictions by operation or aircraft from work closing the runway', () => {
    for (const reason of ['CIRCUITS', 'TRAINING', 'CIVILIAN ACFT', 'B737', 'HEL', 'IFR OPS'])
      expect(runwayClosures('RWY 06/24 CLSD FOR ' + reason)[0].state, reason).toBe('restricted');
    for (const reason of ['ACFT RECOVERY', 'IFR FLT CHECK', 'MAINT'])
      expect(runwayClosures('RWY 06/24 CLSD FOR ' + reason)[0].state, reason).toBe('full');
  });
  it('tells a closed aerodrome from a limited or unrelated closure', () => {
    for (const s of ['CWC1 WHITE CITY (RADOMSKY) AMEND PUBLICATIONS: AD PERMANENTLY CLSD', 'AD PERMANENTLY CLSD', 'AD CLSD', 'AD CLSD DUE SNOW REMOVAL', 'AD CLSD FOR MAINT', 'AD CLSD TO ALL ACFT', 'CYQB QUEBEC/JEAN LESAGE INTL AD CLSD']) expect(aerodromeClosure(s), s).toBe('full');
    for (const s of ['AD CLSD WHEN RVR BLW 1200FT', 'AD AVBL 30MIN PN', 'AD NOT AVBL TO HEL', 'AD CLSD TO NON-SKED ACFT', 'AD CLSD EXC MEDEVAC', 'AD CLSD FOR MAINT EXC MEDEVAC', 'AD CLSD, 2 HR PPR']) expect(aerodromeClosure(s), s).toBe('partial');
    for (const s of ['TWY AD CLSD', 'RWY 06L/24R CLSD', 'TWY A CLSD', 'AD BEACON U/S', 'RWY 11/29 CLSD WHEN AD CLSD']) expect(aerodromeClosure(s), s).toBeNull();
  });
});

describe('alerts', () => {
  const NOW = at('201510');
  const view = (metar: string, notams: string[] = [], atis = '') => buildAirportView('CYUL', {
    wx: { CYUL: { metar: parseMetar(metar, REF), metarSource: 'x', taf: null, tafSource: null, recent: [], alternates: [], errors: [] } },
    atis: atis ? { stations: { CYUL: { bulletins: [parseAtis(atis, { source: 'arinc', station: 'CYUL', ref: REF })] } } } as never : null,
    notam: { notams: notams.map((e, i) => parseNotam(`(A${1000 + i}/26 NOTAMN\nQ) CZUL/${/^AD/.test(e) ? 'QFALC' : 'QMRLC'}/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) 2612201000 C) 2612211000\nE) ${e})`, { queriedFor: 'CYUL', source: 't' })!), rsc: {}, perSite: { CYUL: { ok: true } } } as never,
    alerts: [], staleMetarMin: 75, staleAtisMin: 90, now: NOW,
    limits: { dry: 25, wet: 15, contam: 10, tail: 5, nearXw: 3, nearTw: 1 },
  });
  const codes = (v: ReturnType<typeof view>) => v.attention.map(a => `${a.code}:${a.level}`);
  it('flags snow, an unknown sky and a closed aerodrome', () => {
    expect(codes(view('METAR CYUL 201500Z 27005KT 6SM -SN BKN030 M05/M08 A2990'))).toContain('SNOW:warn');
    expect(codes(view('METAR CYUL 201500Z 27005KT ////SM FG VV/// M05/M05 A2990'))).toContain('WXUNK:warn');
    expect(codes(view('METAR CYUL 201500Z 27005KT 15SM SKC M05/M08 A2990', ['AD CLSD']))).toContain('ADCLSD:crit');
  });
  it('distinguishes airport restrictions from a complete closure', () => {
    const m = 'METAR CYUL 201500Z 27005KT 15SM SKC M05/M08 A2990';
    const restricted = view(m, ['AD CLSD EXC MEDEVAC']);
    expect(codes(restricted)).toContain('ADRESTR:warn');
    expect(restricted.airportClosures).toHaveLength(0);
    expect(view(m, ['AD CLSD FOR MAINT']).airportClosures).toHaveLength(1);
  });
  it('a closed runway is critical only when the ATIS has it in use', () => {
    const m = 'METAR CYUL 201500Z 27005KT 15SM SKC M05/M08 A2990', n = ['RWY 06L/24R CLSD'];
    expect(codes(view(m, n))).toContain('CLSD:warn');
    const old = view(m, n, 'CYUL ARR ATIS INFO A 1300Z. LANDING RWY 24R.');
    expect(old.inUse).toContain('24R');
    expect(codes(old)).toContain('CLSD:warn');
    expect(codes(view(m, n, 'CYUL ARR ATIS INFO A 1500Z. LANDING RWY 24R.'))).toContain('CLSD:crit');
    expect(codes(view(m, n, 'CYUL ARR ATIS INFO A 1500Z. LANDING RWY 24L.'))).toContain('CLSD:warn');
  });
});

const row = (id: string, a: string) => ({ id, kind: 'single', arr: a, dep: a, use: [{ a: [a], d: [a] }], cells: { visual: '30', vmc: '30', imc: '30', cat2: '10', cat3: '10' }, cat23Raw: '10', note: '' });
const DATA = {
  source: 't', rateNote: '', airports: { CXXX: { name: 'T', appendix: '', pages: '', headers: {}, thresholds: { visual: { ceilFt: 3000, visSm: 5 }, vmc: { ceilFt: 1500, visSm: 3 } }, rows: [row('A', '09'), row('B', '27')], notes: [], winter: [] } },
  crosswind: { mats: { dry: 25, wet: 15, lowVisSm: 1, lowVisRvrFt: 4000, ref: '', text: '' }, airports: {} },
  rules: { spikeRecoveryMin: 15, holdMin: 8, holdMax: 18, apreqMaxDelayMin: 25, apreqMaxConstraintMin: 100, apreqLongAvgMin: 12, sustainedMin: 60, advisoryAirports: [], delayReportMin: 10 },
  refs: {}, decisionFields: [], factors: [], matrix: [], excerpts: {},
} as unknown as AtfmData;
type F = { eta: string; etd: string };
function demand(flights: F[], rates: number[] | null = Array(24).fill(30), aar: number | null = 40) {
  const buckets = Array.from({ length: 48 }, (_, i) => {
    const ms = at('201200') + i * 900_000, iso = new Date(ms).toISOString();
    const fs = flights.filter(f => { const t = at('20' + f.eta); return t >= ms && t < ms + 900_000; });
    return { day: Number(iso.slice(8, 10)), time: iso.slice(11, 16).replace(':', ''), counts: [{ type: 'STATUS', name: 'Departing', count: String(fs.length) }],
      flights: fs.map((f, j) => ({ acid: `T${i}X${j}`, type: 'A320', origin: 'CYOW', etd: `${f.etd[0]}20/${f.etd.slice(1)}`, destination: 'CXXX', eta: `E20/${f.eta}`, ete: '60', departureCenter: 'CZY', majorAirline: 'ACA' })) };
  });
  return parseAadc({ name: 'CXXX', dateTime: '201500', month: 12, day: 20, year: 2026, defaultAarRate: aar, control: 'No GDP', rates: rates ?? [], fixes: [], timeBuckets: buckets }, REF);
}
const check = (over: Partial<Parameters<typeof runCheck>[0]>) => runCheck({
  icao: 'CXXX', data: DATA, now: at('201505'), hours: 3, arr: ['09'], dep: ['09'], metar: parseMetar('METAR CXXX 201500Z 09010KT 15SM SKC M05/M10 A3000', REF), metarFresh: true,
  taf: parseTaf('TAF CXXX 201440Z 2015/2112 09010KT P6SM SKC', REF), rvrFt: null, surfaceNow: () => 'dry', hdg: r => (r === '09' ? 90 : 270), recip: r => (r === '09' ? '27' : '09'),
  closedMin: () => 0, vigie: { contam: 10, tail: 5 }, demand: null, winter: 'off', ...over,
})!;

describe('capacity check', () => {
  it('weights a five-minute override without rounding it to a whole arrival', () => {
    const aar = { periods: [{ from: new Date(at('201505')).toISOString(), to: new Date(at('201510')).toISOString(), rate: 12 }] };
    const r = check({ demand: demand([]), aar });
    expect(r.hours[0]).toMatchObject({ fsm: 28.5, fsmFrom: 'own' });
    expect(r.hours[1]).toMatchObject({ fsm: 30, fsmFrom: 'faa' });
  });
  it('withholds the hourly plan and GDP across a full airport closure even if a runway is available', () => {
    const r = check({ demand: demand([]), airportClosures: [
      { start: '2026-12-20T15:00Z', end: '2026-12-20T15:05Z' },
      { start: '2026-12-20T16:05Z', end: '2026-12-20T16:10Z' },
    ] });
    expect(r.hours.map(h => h.plan)).toEqual([30, null, 30]);
    expect(r.hours[1].blockedBy).toEqual(['airport']);
    expect(r.assessment).toMatchObject({ status: 'blocked', gdp: null, gdpByTier: [] });
  });
  it('a flight past its departure time is not landing now', () => {
    const late = Array.from({ length: 20 }, () => ({ eta: '1510', etd: 'P1410' }));
    const r = check({ demand: demand(late) });
    expect(r.late).toEqual({ moved: 20, dropped: 0 });
    expect(r.assessment!.noTmi.byHour.find(x => x.start === at('201500'))?.max ?? 0).toBe(0);
    expect(r.hours[0].demand).toBe(20); // the FAA's count stays as published
    expect(check({ demand: demand([{ eta: '1530', etd: 'P1100' }]) }).late).toEqual({ moved: 0, dropped: 1 });
  });
  it('says where the rate comes from, and uses the rates entered in the Demand tab', () => {
    expect(check({ demand: demand([]) }).hours[0]).toMatchObject({ fsm: 30, fsmFrom: 'faa' });
    expect(check({ demand: demand([], null) }).hours[0]).toMatchObject({ fsm: 40, fsmFrom: 'default' });
    const own = check({ demand: demand([]), aar: { base: null, periods: [{ from: new Date(at('201600')).toISOString(), to: new Date(at('201700')).toISOString(), rate: 20 }] } });
    expect(own.hours.map(h => [h.fsm, h.fsmFrom])).toEqual([[30, 'faa'], [20, 'own'], [30, 'faa']]);
  });
  it('a ten-minute closure is shown but does not take the hour out', () => {
    const iv = [{ start: new Date(at('201555')).toISOString(), end: new Date(at('201605')).toISOString() }];
    const r = check({ closedMin: (rwy, a, b) => (rwy === '09' ? closedMinutes(iv, a, b) : 0) });
    expect(r.hours.slice(0, 2).map(h => [h.config?.row.id, h.rwys[0].closedMin])).toEqual([['A', 5], ['A', 5]]);
    const long = [{ start: new Date(at('201600')).toISOString(), end: null }, { start: new Date(at('201610')).toISOString(), end: null }];
    expect(closedMinutes(long, at('201600'), at('201700'))).toBe(60);
    expect(check({ closedMin: (rwy, a, b) => (rwy === '09' ? closedMinutes(long, a, b) : 0) }).hours[1].config?.row.id).not.toBe('A');
  });
  it('points out a variable wind over a limit', () => {
    expect(check({ metar: parseMetar('METAR CXXX 201500Z VRB30KT 15SM SKC M05/M10 A3000', REF) }).hours[0].rwys[0].vrbOver).toBe(true);
    expect(check({}).hours[0].rwys[0].vrbOver).toBe(false);
  });
});

describe('GDP model', () => {
  const params = (over: Partial<GdpParams>): GdpParams => ({ start: at('201600'), end: at('201800'), rates: [40], afterRate: () => 40, popups: 0, scope: parseScope('CZY'), now: at('201200'), ...over });
  const many = (n: number, hour: string) => Array.from({ length: n }, (_, i) => ({ eta: hour + String(Math.floor((i * 60) / n)).padStart(2, '0'), etd: 'P1500' }));
  it('a rate of 37.5 gives 75 slots in two hours, not 76', () => {
    const r = modelGdp(demand([...many(100, '16')]), params({ rates: [37.5, 37.5] }));
    expect(r.flights.filter(f => f.slot != null && f.slot < at('201800')).length).toBe(75);
  });
  it('warns of arrivals already waiting at the start', () => {
    const d = demand([...many(60, '15'), ...many(30, '16')]);
    expect(modelGdp(d, params({ beforeRate: () => 40 })).warnings).toContainEqual({ code: 'backlog', n: 20 });
    expect(modelGdp(d, params({ beforeRate: () => 60 })).warnings.some(w => w.code === 'backlog')).toBe(false);
  });
});

describe('traffic', () => {
  const ac = (o: Partial<TrafficAc>): TrafficAc => ({ h: 'c00001', c: null, r: null, t: null, a: 5000, gs: 200, trk: 90, vr: 0, sq: null, em: null, lat: 45, lon: -73, age: 1, src: 'adsb_icao', ...o });
  it('a MEDEVAC or minimum fuel is not an emergency', () => {
    expect([emergencyOf(ac({ em: 'lifeguard' })), emergencyOf(ac({ em: 'minfuel' })), emergencyOf(ac({ em: 'general' })), emergencyOf(ac({ em: 'lifeguard', sq: '7700' }))]).toEqual([null, null, 'other', '7700']);
    expect(priorityOf(ac({ em: 'lifeguard' }))).toBe('lifeguard');
  });
  it('KAL71 and KAL071 are the same flight', () => {
    const arr = emptyFlowSet(); arr.ids.add('KAL071');
    expect(roleOf(ac({ c: 'KAL71' }), { arr, dep: null })).toBe('arr');
    expect(roleOf(ac({ c: 'KAL710' }), { arr, dep: null })).toBeNull();
  });
  it('keeps aircraft with only a GPS altitude, leaves out vehicles, says when the list is cut', () => {
    const p = { lat: 45, lon: -73, seen_pos: 1 };
    const r = normalizeAdsb({ ac: [{ hex: 'a1', alt_geom: 9000, ...p }, { hex: 'a2', category: 'C2', alt_baro: 'ground', ...p }] });
    expect(r).toMatchObject({ total: 1, ac: [{ h: 'a1', a: 9000, ag: true }] });
    const full = (n: number) => normalizeAdsb({ ac: Array.from({ length: n }, (_, i) => ({ hex: i.toString(16), alt_baro: 1, ...p })) });
    expect(full(MAX_AC).truncated).toBeUndefined();
    expect(full(MAX_AC + 1)).toMatchObject({ truncated: true });
  });
});

describe('access', () => {
  const req = (cookie: string) => new Request('https://x.test/api/wx', { headers: { cookie } });
  it('a session ends on the server, and cannot be extended or forged', async () => {
    vi.stubEnv('VIGIE_PASSCODE', 'p');
    const ok = await sessionToken('p'), [, sig] = ok.split('.');
    expect(await guard(req(`vigie_session=${ok}`))).toBeNull();
    for (const bad of [await sessionToken('p', Date.now() - 1000), await sessionToken('q'), `99999999999.${sig}`, sig, ''])
      expect((await guard(req(`vigie_session=${bad}`)))?.status, bad).toBe(401);
    const res = await handleAuth(new Request('https://x.test/api/auth', { method: 'POST', body: JSON.stringify({ passcode: 'p' }) }));
    expect(await guard(req(res.headers.get('set-cookie')!.split(';')[0]))).toBeNull();
  });
  it('production without a passcode serves no licensed data and spends no credits', async () => {
    vi.stubEnv('VIGIE_PASSCODE', ''); vi.stubEnv('VERCEL_ENV', 'production'); vi.stubEnv('VIGIE_DATA_KEY', 'k'); vi.stubEnv('VIGIE_FR24_KEY', 'k');
    const j = await (await handleTiers(new Request('https://x.test/api/tiers?what=procedures'))).json();
    expect(j.configured).toBe(false); expect(j.error).toContain('VIGIE_PASSCODE');
    expect((await handleTracks(new Request('https://x.test/api/tracks?what=fr24&cs=ACA1'))).status).toBe(403);
  });
  it('refuses a Flightradar24 box wider than the airport area', async () => {
    const ask = async (b: string) => (await handleTracks(new Request(`https://x.test/api/tracks?what=fr24ap&ap=CYUL&dir=in&b=${b}`))).status;
    expect(await ask('80,-80,-180,180')).toBe(400);
    expect(await ask('48.80,42.14,-78.49,-69.00')).toBe(200);
  });
  it('stops at the daily Flightradar24 credits', async () => {
    _resetFr24Budget(); vi.stubEnv('VIGIE_FR24_DAILY_CREDITS', '310'); vi.stubEnv('BLOB_STORE_ID', ''); vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    expect(await reserveFr24(300)).toBe(true); expect(await reserveFr24(300)).toBe(false);
    await settleFr24(300, 6); expect(await reserveFr24(300)).toBe(true); expect(await reserveFr24(8)).toBe(false);
    _resetFr24Budget();
  });
});

describe('watch periods', () => {
  it('writes a period near now without dates, +1 for tomorrow', () => {
    const now = at('202100');
    expect(nearSpan(at('202300'), at('202330'), now)).toBe('2300Z–2330Z');
    expect(nearSpan(at('202300'), at('211300'), now)).toBe('2300Z–1300Z +1');
    expect(nearSpan(at('192300'), at('210100'), now)).toBe('2300Z −1–0100Z +1');
  });
});
