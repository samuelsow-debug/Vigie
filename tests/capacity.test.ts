// Capacity check. The ATFM Policy Manual's tables and criteria are NOT in this repository: every rate, threshold and
// rule below is invented for the tests (airport CXXX does not exist), so each result can be worked out by hand.
import { describe, expect, it } from 'vitest';
import { revision } from './fixtures/gdpUpdate';
import { parseAadc } from '../shared/aadc';
import {
  categoryOf, holdingModel, hourWeather, isAdverse, isWinterWx, matchConfig, parseCell, rateFor, runCheck, surfaceLater, xwLimits,
  type AtfmData, type AtfmRow, type CheckInput,
} from '../shared/capacity';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';

const row = (id: string, kind: string, arr: string, dep: string, c: [string, string, string, string, string], use: AtfmRow['use']): AtfmRow =>
  ({ id, kind, arr, dep, cells: { visual: c[0], vmc: c[1], imc: c[2], cat2: c[3], cat3: c[4] }, cat23Raw: `${c[3]}/${c[4]}`, use, note: '' });

const DATA: AtfmData = {
  source: 'invented', rateNote: 'invented',
  airports: {
    CXXX: {
      name: 'Testville', appendix: 'Z', pages: '1', headers: { visual: 'V', vmc: 'M', imc: 'I', cat23: 'C' },
      thresholds: { visual: { ceilFt: 3000, visSm: 5 }, vmc: { ceilFt: 1500, visSm: 3 } },
      rows: [
        row('DUAL', 'dual', '09L/09R', '09L/09R', ['40-44+', '36-40', '30', '12-14', '8'], [{ a: ['09L', '09R'], d: ['09L', '09R'] }]),
        row('SEG', 'land1', '09R', '09L', ['30*', '28', '24-26', 'N/A', 'N/A'], [{ a: ['09R'], d: ['09L'] }]),
        row('SEG-B', 'land1', '09R', '09L', ['29', '27', '22', 'N/A', 'N/A'], [{ a: ['09R'], d: ['09L'] }]),
        row('S18', 'single', '18', '18', ['_', '20', '16 or less', 'N/A', 'N/A'], [{ a: ['18'], d: ['18'] }]),
        row('S27', 'single', '27R', '27R', ['22', '22', '<20', '6', '6'], [{ a: ['27R'], d: ['27R'] }]),
        row('DUAL27', 'dual', '27L/27R', '27L/27R', ['40-44+', '36-40', '30', 'N/A', 'N/A'], [{ a: ['27L', '27R'], d: ['27L', '27R'] }]),
        row('S36', 'single', '36', '36', ['18', '18', '16', 'N/A', 'N/A'], [{ a: ['36'], d: ['36'] }]),
      ],
      notes: [], winter: [{ label: 'storm', aar: '18-20', kinds: ['dual', 'land1'] }],
    },
  },
  crosswind: {
    mats: { dry: 22, wet: 12, lowVisSm: 1, lowVisRvrFt: 4000, ref: 'M', text: 'x' },
    airports: { CYYY: { dry: 28, wet: 18, contam: 8, ref: 'own', text: 'y' } },
  },
  rules: { spikeRecoveryMin: 15, holdMin: 8, holdMax: 18, apreqMaxDelayMin: 25, apreqMaxConstraintMin: 100, apreqLongAvgMin: 12, sustainedMin: 60, advisoryAirports: ['CXXX'], delayReportMin: 10 },
  refs: {}, decisionFields: [], factors: [], matrix: [], excerpts: {},
};
const AP = DATA.airports.CXXX;
const THR = AP.thresholds;
const REF = new Date('2026-11-30T11:30:00Z');
const T = (hhmm: string) => Date.parse(`2026-11-30T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);
const HDG: Record<string, number> = { '09L': 90, '09R': 90, '27L': 270, '27R': 270, '18': 180, '36': 0 };
const RECIP: Record<string, string> = { '09L': '27R', '27R': '09L', '09R': '27L', '27L': '09R', '18': '36', '36': '18' };

/** AADC feed: `n[i]` flights per 15-min bucket from 11:00; flights before `airborneUntil` are airborne; FSM AAR `aar`. */
function demand(n: number[], airborneUntil = '1100', aar = 40) {
  const buckets = n.map((k, i) => {
    const ms = T('1100') + i * 15 * 60_000;
    const hhmm = new Date(ms).toISOString().slice(11, 16).replace(':', '');
    const air = ms < T(airborneUntil);
    // ETAs spread evenly over the 15 minutes
    const at = (j: number) => new Date(ms + Math.floor((j * 15) / Math.max(1, k)) * 60_000).toISOString().slice(11, 16).replace(':', '');
    // one hour of flight; a flight still on the ground at 1105 leaves at 1110 at the earliest
    const off = (j: number) => air ? '1000' : new Date(Math.max(T('1110'), ms + Math.floor((j * 15) / Math.max(1, k)) * 60_000 - 3600_000)).toISOString().slice(11, 16).replace(':', '');
    const flights = Array.from({ length: k }, (_, j) => ({ acid: `T${i}${j}`, type: 'A320', origin: j % 2 ? 'CYOW' : 'KBOS', etd: `${air ? 'E' : 'P'}30/${off(j)}`, destination: 'CXXX', eta: `E30/${at(j)}`, ete: '60', departureCenter: j % 2 ? 'CZY' : 'ZBW', majorAirline: 'ACA' }));
    const counts = [{ type: 'STATUS', name: 'Flight Active', count: String(air ? k : 0) }, { type: 'STATUS', name: 'Departing', count: String(air ? 0 : k) }];
    return { day: 30, time: hhmm, counts, flights };
  });
  return parseAadc({ name: 'CXXX', dateTime: '301100', month: 11, day: 30, year: 2026, defaultAarRate: aar, control: 'No GDP', rates: Array(16).fill(aar), fixes: [], timeBuckets: buckets }, REF);
}

const metar = (s: string) => parseMetar(`METAR CXXX ${s}`, REF);
const taf = (s: string) => parseTaf(`TAF CXXX 301040Z 3011/0111 ${s}`, REF);
const input = (over: Partial<CheckInput> = {}): CheckInput => ({
  icao: 'CXXX', data: DATA, now: T('1105'), hours: 4, arr: ['09L', '09R'], dep: ['09L', '09R'],
  metar: metar('301100Z 09010KT P6SM FEW050 M02/M08 A3000'), metarFresh: true, taf: taf('09010KT P6SM FEW050'), rvrFt: null,
  surfaceNow: () => 'dry', hdg: r => HDG[r] ?? null, recip: r => RECIP[r] ?? null, closedMin: () => 0, vigie: { contam: 10, tail: 5 },
  demand: demand(Array(16).fill(5)), winter: 'auto', ...over,
});

describe('table cells', () => {
  it('reads ranges, plus, asterisks, upper bounds, loading and N/A', () => {
    expect(parseCell('40-44+')).toMatchObject({ lo: 40, hi: 44, plus: true });
    expect(parseCell('30*')).toMatchObject({ lo: 30, hi: 30, star: true });
    expect(parseCell('36 (28/8)')).toMatchObject({ lo: 36, hi: 36, loading: '28/8' });
    expect(parseCell('36 or less (28/8)')).toMatchObject({ lo: 36, hi: 36, upper: true, loading: '28/8' });
    expect(parseCell('<20')).toMatchObject({ lo: 20, upper: true });
    expect(parseCell('N/A').na).toBe(true);
    expect(parseCell('_').na).toBe(true);
    expect(parseCell('').blank).toBe(true);
  });
});

describe('configuration from the ATIS', () => {
  it('matches exact runway sets, lists rows with the same runways, and falls back to the nearest row', () => {
    const m = matchConfig(AP.rows, ['09L', '09R'], ['09L', '09R']);
    expect(m.row?.id).toBe('DUAL');
    expect(m.exact).toBe(true);
    const seg = matchConfig(AP.rows, ['9R'], ['09L']);
    expect(seg.row?.id).toBe('SEG');
    expect(seg.alternates.map(r => r.id)).toEqual(['SEG-B']);
    const near = matchConfig(AP.rows, ['09R'], ['27R']);
    expect(near.exact).toBe(false);
    expect(near.row?.id).toBe('SEG');
    expect(matchConfig(AP.rows, [], []).row).toBeNull();
  });
});

describe('weather category', () => {
  it('reads the thresholds, RVR and the below-CAT I range', () => {
    const c = (sm: number | null, ceil: number | null) => categoryOf({ vis: sm == null ? null : { sm, plus: false, minus: false, raw: '' }, ceilingFt: ceil, cavok: false }, THR).cat;
    expect(c(6, null)).toBe('visual');
    expect(c(6, 2000)).toBe('vmc');
    expect(c(2, 5000)).toBe('imc');
    expect(c(0.375, 1000)).toBe('cat2');
    expect(c(0.125, 1000)).toBe('cat3');
    expect(c(2, 150)).toBe('cat2');
    expect(categoryOf({ vis: null, ceilingFt: null, cavok: true }, THR).cat).toBe('visual');
    expect(categoryOf({ vis: null, ceilingFt: 5000, cavok: false }, THR)).toEqual({ cat: null, partial: true });
    expect(categoryOf({ vis: { sm: 6, plus: true, minus: false, raw: '' }, ceilingFt: null, cavok: false }, THR, 1800).cat).toBe('cat2');
    expect(categoryOf({ vis: { sm: 6, plus: true, minus: false, raw: '' }, ceilingFt: null, cavok: false }, THR, 1000).cat).toBe('cat3');
  });
  it('flags winter-storm and adverse weather, and the later surface', () => {
    expect(isWinterWx(['SN'], 2)).toBe(true);
    expect(isWinterWx(['-SN'], 3)).toBe(false);
    expect(isWinterWx(['-SN'], 0.5)).toBe(true);
    expect(isWinterWx(['BLSN'], 0.5)).toBe(false);
    expect(isWinterWx(['-FZRA'], 5)).toBe(true);
    expect(isAdverse(['TSRA'])).toBe(true);
    expect(isAdverse(['-RA'])).toBe(false);
    expect(isAdverse([], true)).toBe(true);
    expect(surfaceLater('dry', ['-RA'])).toBe('wet');
    expect(surfaceLater('wet', ['-SN'])).toBe('wet');
    expect(surfaceLater('dry', ['SN'])).toBe('contam');
    expect(surfaceLater('dry', ['-SN', 'BLSN'])).toBe('wet');
    expect(surfaceLater('dry', ['-FZDZ'])).toBe('contam');
    expect(surfaceLater('contam', [])).toBe('contam');
  });
  it('takes the METAR for the hour in progress and the TAF after, with TEMPO groups as a risk', () => {
    const o = { metar: metar('301100Z 09010KT P6SM FEW050 M02/M08 A3000'), metarFresh: true, taf: taf('09010KT P6SM FEW050 FM301300 18015KT 2SM -SN OVC012 TEMPO 3014/3016 1/8SM +SN VV001'), rvrFt: null };
    const now = T('1105');
    expect(hourWeather(o, T('1100'), now, THR)).toMatchObject({ source: 'metar', cat: 'visual' });
    expect(hourWeather(o, T('1200'), now, THR)).toMatchObject({ source: 'taf', cat: 'visual', risk: null });
    const h13 = hourWeather(o, T('1300'), now, THR);
    expect(h13).toMatchObject({ source: 'taf', cat: 'imc' }); // 2SM OVC012
    const h14 = hourWeather(o, T('1400'), now, THR);
    expect(h14.risk?.label).toBe('TEMPO');
    expect(h14.risk?.cat).toBe('cat3');
    expect(hourWeather({ ...o, metarFresh: false }, T('1100'), now, THR).source).toBe('taf');
    expect(hourWeather({ ...o, taf: null }, T('1500'), now, THR).source).toBe('none');
  });
});

describe('crosswind criteria', () => {
  it('uses the airport’s own values or the MATS chart (reduced in low visibility); the chart’s wet value for contaminated', () => {
    expect(xwLimits(DATA, 'CYYY', 0.5, null, 10)).toMatchObject({ dry: 28, wet: 18, contam: 8, contamNotInManual: false });
    expect(xwLimits(DATA, 'CXXX', 3, null, 10)).toMatchObject({ dry: 22, wet: 12, contam: 12, lowVis: false, contamNotInManual: true });
    expect(xwLimits(DATA, 'CXXX', 0.5, null, 10)).toMatchObject({ dry: 12, lowVis: true });
    expect(xwLimits(DATA, 'CXXX', 0.5, 5000, 10)).toMatchObject({ dry: 22, lowVis: false });
    expect(xwLimits(DATA, 'CXXX', 3, null, 15).contam).toBe(12);
  });
});

describe('rates', () => {
  it('reads the category column, falls back from a missing VISUAL value, and caps winter storms', () => {
    const s18 = AP.rows.find(r => r.id === 'S18')!;
    const r = rateFor(AP, s18, s18.use[0], 'visual', false)!;
    expect(r).toMatchObject({ col: 'vmc', fallback: true, lo: 20, hi: 20 });
    const dual = AP.rows[0];
    expect(rateFor(AP, dual, dual.use[0], 'visual', false)).toMatchObject({ lo: 40, hi: 44, open: true });
    expect(rateFor(AP, dual, dual.use[0], 'vmc', true)).toMatchObject({ lo: 18, hi: 20, open: false, winter: { label: 'storm' } });
    expect(rateFor(AP, dual, dual.use[0], 'cat3', false)).toMatchObject({ lo: 8, hi: 8 });
    expect(rateFor(AP, AP.rows[1], AP.rows[1].use[0], 'cat2', false)).toBeNull();
  });
});

describe('airborne holding model (slot − ETA)', () => {
  it('gives each flight the next free slot at the hour’s rate', () => {
    const f = (acid: string, hhmm: string, airborne = true) => ({ acid, origin: 'X', center: 'CZY', eta: T(hhmm), airborne });
    const m = holdingModel([f('A', '1200'), f('B', '1200'), f('C', '1200'), f('D', '1250')], () => 6, T('1200'), T('1400'));
    expect(m.flights.map(x => x.delay)).toEqual([0, 10, 20, 0]);
    expect(m).toMatchObject({ maxDelay: 20, avgDelay: 15, delayed: 2, queueFrom: T('1200'), queueTo: T('1220'), clearsAt: T('1220'), unserved: 0 });
    // no rate during 12:00–13:00: the flights wait for the next hour
    const z = holdingModel([f('A', '1210'), f('B', '1210')], ms => (ms < T('1300') ? 0 : 30), T('1200'), T('1400'));
    expect(z.flights.map(x => x.delay)).toEqual([50, 52]);
    const none = holdingModel([f('A', '1210')], () => 0, T('1200'), T('1300'));
    expect(none).toMatchObject({ unserved: 1, clearsAt: null });
  });
});

describe('capacity check', () => {
  it('applies updated scenarios only to the correct program and leaves the no-TMI calculation alone', () => {
    const d = demand([5,5,5,5,13,13,13,13,13,13,13,13,4,4,4,4]);
    const baseline = runCheck(input({ demand: d }))!.assessment!;
    const data = { ...DATA, airports: { CYUL: AP, CYYZ: AP } };
    const common = { data, demand: d, scopeUpdate: revision };
    const yz = runCheck(input({ ...common, icao: 'CYYZ' }))!.assessment!;
    expect(yz.gdpByTier.map(g => g.scopeName)).toEqual(['Tier 2','Tier 2.1','Tier 2.2','Tier 2.3','Tier 2.4','Tier 2.5','ALL']);
    expect(yz.gdp).toBeNull();
    expect(yz.noTmi).toEqual(baseline.noTmi);
    const ul = runCheck(input({ ...common, icao: 'CYUL', individualFor: (s, e) => {
      expect([s, e]).toEqual([baseline.gdp!.start, baseline.gdp!.end]);
      return f => f.acid === 'T41';
    } }))!.assessment!;
    expect(ul.gdpByTier.map(g => g.individual?.length)).toEqual([1,1,0]);
    expect(ul.noTmi).toEqual(baseline.noTmi);
    expect(runCheck(input({ ...common, icao: 'CYUL', scopeError: true }))!.assessment!.gdpByTier).toEqual([]);
  });
  it('starts from the FSM AAR, keeps the ATIS configuration while the wind allows it, and flags an AAR under the manual', () => {
    const r = runCheck(input({ demand: demand(Array(16).fill(5), '1100', 38) }))!;
    expect(r.start).toMatchObject({ why: 'atis' });
    expect(r.start.row?.id).toBe('DUAL');
    expect(r.hours).toHaveLength(4);
    expect(r.hours[0]).toMatchObject({ fsm: 38, plan: 38, planWhy: 'fsm', belowManual: true, demand: 20, why: 'atis', blockedBy: [] });
    expect(r.hours[1]).toMatchObject({ why: 'kept', changedFrom: null });
    expect(r.hours[0].config).toMatchObject({ lo: 40, hi: 44, open: true, col: 'visual' });
    expect(r.assessment).toMatchObject({ status: 'ok', degree: 'no', advisory: false, gdp: null, configChanges: [] });
    expect(r.assessment!.below).toEqual([0, 1, 2, 3]);
  });
  it('caps an FSM AAR above the manual’s range for the forecast weather', () => {
    const r = runCheck(input({ taf: taf('09010KT P6SM FEW050 FM301200 09010KT 2SM -RA OVC008') }))!;
    expect(r.hours[0]).toMatchObject({ plan: 40, planWhy: 'fsm' });
    expect(r.hours[1].wx.cat).toBe('imc');
    expect(r.hours[1]).toMatchObject({ plan: 30, planWhy: 'capped' });
    expect(r.assessment!.capped).toEqual([1, 2, 3]);
  });
  it('calls a one-hour excess that clears with short holding a spike, with an advisory', () => {
    // 12:00–13:00: 48 flights at an FSM AAR of 40 (8 over); later hours light
    const r = runCheck(input({ demand: demand([5, 5, 5, 5, 12, 12, 12, 12, 4, 4, 4, 4, 4, 4, 4, 4]) }))!;
    const a = r.assessment!;
    expect(a).toMatchObject({ status: 'spike', degree: 'marginally', overHours: [1], excess: 8, longestMin: 60, recovers: true, holdingFits: true, advisory: true, gdp: null });
    expect(a.noTmi.maxDelay).toBeGreaterThanOrEqual(8);
    expect(a.noTmi.maxDelay).toBeLessThanOrEqual(18);
  });
  it('calls two hours well over the AAR continuous, with a GDP estimate at the planning AAR on the first tier', () => {
    const r = runCheck(input({ demand: demand([5, 5, 5, 5, 13, 13, 13, 13, 13, 13, 13, 13, 4, 4, 4, 4]), tiers: [{ name: 'T1', scope: 'CZY' }, { name: 'T2', scope: 'CZY ZBW' }] }))!;
    const a = r.assessment!;
    expect(a).toMatchObject({ status: 'sustained', degree: 'continuously', overHours: [1, 2], excess: 24, longestMin: 120, holdingFits: false });
    expect(a.noTmi.maxDelay).toBeGreaterThan(18);
    // the program runs until the queue clears, not only while demand exceeds
    // T1 (CZY) holds half the flights: enough to spread the 24-flight excess; both tiers are estimated
    expect(a.gdp).toMatchObject({ start: T('1200'), scopeName: 'T1', scope: 'CZY', airborneExempt: 0 });
    expect(a.gdpByTier.map(g => g.scopeName)).toEqual(['T1', 'T2']);
    expect(a.gdpByTier[1].controlled).toBeGreaterThan(a.gdpByTier[0].controlled);
    expect(a.gdp!.end).toBeGreaterThan(T('1400'));
    expect(a.gdp!.rates).toEqual(Array((a.gdp!.end - a.gdp!.start) / 3600_000).fill(40));
    expect(a.main).toMatchObject({ from: T('1200'), to: T('1400'), excess: 24, significant: 2, cleared: true });
    expect(a.gdp!.controlled).toBeGreaterThan(0);
    expect(a.gdp!.avgDelay).toBeGreaterThan(0);
  });
  it('keeps separate excess periods apart and judges the largest one', () => {
    const n = [5, 5, 5, 5, 11, 11, 11, 11, 4, 4, 4, 4, 13, 13, 13, 13];
    const r = runCheck(input({ demand: demand(n) }))!;
    const a = r.assessment!;
    expect(a.periods.map(p => [p.from, p.excess])).toEqual([[T('1200'), 4], [T('1400'), 12]]);
    expect(a.main).toMatchObject({ from: T('1400'), excess: 12 });
    expect(a).toMatchObject({ status: 'spike', excess: 12, totalExcess: 16, span: { from: T('1400'), to: T('1500') } });
    expect(a.periods[0].clearsAt).toBeLessThan(T('1400'));
  });
  it('calls a small excess over two hours marginal', () => {
    const r = runCheck(input({ demand: demand([5, 5, 5, 5, 11, 10, 11, 10, 11, 10, 11, 10, 4, 4, 4, 4]) }))!;
    expect(r.assessment).toMatchObject({ status: 'sustained', degree: 'marginally', excess: 4 });
  });
  it('turns the configuration the other way when the wind turns (tailwind), not to the highest rate', () => {
    const r = runCheck(input({ taf: taf('09010KT P6SM FEW050 FM301200 27015KT P6SM FEW050') }))!;
    expect(r.hours[1]).toMatchObject({ why: 'wind', blockedBy: ['tail'] });
    expect(r.hours[1].config?.row.id).toBe('DUAL27');
    expect(r.hours[1].changedFrom?.id).toBe('DUAL');
    expect(r.hours[2]).toMatchObject({ why: 'kept', changedFrom: null });
    expect(r.assessment!.configChanges).toHaveLength(1);
    expect(r.assessment!.configChanges[0]).toMatchObject({ at: T('1200'), why: 'wind' });
  });
  it('goes to the runway most into the wind when both directions are over the crosswind limit', () => {
    const r = runCheck(input({ taf: taf('09010KT P6SM FEW050 FM301200 18025KT P6SM FEW050') }))!;
    expect(r.hours[1]).toMatchObject({ why: 'wind', blockedBy: ['xw'] });
    expect(r.hours[1].config?.row.id).toBe('S18');
    expect(r.hours[1].rwys.find(c => c.rwy === '18')).toMatchObject({ cross: 0, over: false });
    // 45° on every runway: no configuration left, the FSM AAR remains visible only as a reference
    const r2 = runCheck(input({ taf: taf('09010KT P6SM FEW050 FM301200 13536KT P6SM FEW050') }))!;
    expect(r2.hours[1]).toMatchObject({ why: 'none', config: null, plan: null, fsm: 40 });
    expect(r2.assessment!.status).toBe('blocked');
    expect(r2.assessment!.configChanges[0]).toMatchObject({ at: T('1200'), to: null });
  });
  it('moves off a closed runway and off a configuration that has no rate in the weather', () => {
    const r = runCheck(input({ closedMin: rwy => (rwy === '09L' || rwy === '27R' ? 60 : 0) }))!;
    expect(r.hours[0].blockedBy).toEqual(['closed']);
    expect(r.hours[1].why).toBe('closed');
    expect(r.hours[1].config?.row.kind).toBe('single');
    const fog = { metar: metar('301100Z 09005KT 1/8SM FG VV001 M02/M02 A3000'), taf: taf('09005KT 1/8SM FG VV001') };
    const d = runCheck(input(fog))!;
    expect(d.hours[0].wx.cat).toBe('cat3');
    expect(d.hours[0].config).toMatchObject({ lo: 8, col: 'cat3' });
    expect(d.hours[0]).toMatchObject({ plan: 8, planWhy: 'capped' });
    const seg = runCheck(input({ ...fog, arr: ['09R'], dep: ['09L'] }))!;
    expect(seg.hours[0]).toMatchObject({ blockedBy: ['cat'], config: null });
    expect(seg.hours[1]).toMatchObject({ why: 'cat' });
    expect(seg.hours[1].config?.row.id).toBe('DUAL');
  });
  it('picks the configuration into the wind when the ATIS gives no runways, honours a row chosen by hand and the winter switch', () => {
    const w = runCheck(input({ arr: [], dep: [] }))!;
    expect(w.start).toMatchObject({ why: 'wind0' });
    expect(w.start.row?.id).toBe('DUAL');
    const m = runCheck(input({ rowId: 'SEG-B', winter: 'on' }))!;
    expect(m.start.why).toBe('manual');
    expect(m.hours[0].config).toMatchObject({ lo: 18, hi: 20, winter: { label: 'storm' } });
    expect(m.hours[0]).toMatchObject({ plan: 20, planWhy: 'capped' });
    expect(runCheck({ ...input(), icao: 'CZZZ' })).toBeNull();
  });
  it('counts firm demand and 15-minute quarters', () => {
    const r = runCheck(input({ demand: demand([2, 3, 4, 5, 6, 6, 6, 6, 1, 1, 1, 1, 1, 1, 1, 1], '1130') }))!;
    expect(r.hours[0]).toMatchObject({ demand: 14, firm: 5, ground: 9, quarters: [2, 3, 4, 5] });
  });
});

describe('unavailable planning capacity', () => {
  it('keeps the published rate separate when all runways are closed, including the ATIS hour', () => {
    const r = runCheck(input({ closedMin: () => 60, demand: demand(Array(16).fill(10)) }))!;
    expect(r.hours.every(h => h.fsm === 40 && h.plan === null && h.planWhy === 'none')).toBe(true);
    expect(r.assessment).toMatchObject({ status: 'blocked', holdingFits: false, gdp: null, gdpByTier: [], noTmi: { flights: [] } });
  });
  it('does not infer an IMC cap or a GDP when the forecast is missing', () => {
    const r = runCheck(input({ taf: null, demand: demand(Array(16).fill(10)) }))!;
    expect(r.hours[0].plan).toBe(40);
    expect(r.hours.slice(1).every(h => h.wx.cat == null && h.config == null && h.plan == null)).toBe(true);
    expect(r.assessment).toMatchObject({ status: 'unknown', capped: [], overHours: [], gdp: null, noTmi: { flights: [] } });
  });
  it('resumes hourly planning when usable runways return', () => {
    const r = runCheck(input({ arr: [], dep: [], closedMin: (_, from) => (from < T('1200') ? 60 : 0) }))!;
    expect(r.hours[0].plan).toBeNull();
    expect(r.hours[1].plan).toBeGreaterThan(0);
    expect(r.assessment!.status).toBe('blocked');
  });
});
