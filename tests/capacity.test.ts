// Capacity check. The ATFM Policy Manual's tables and criteria are NOT in this repository: every rate, threshold and
// rule below is invented for the tests (airport CXXX does not exist), so each result can be worked out by hand.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import {
  categoryOf, decisionText, holdingModel, hourWeather, isAdverse, isWinterWx, matchConfig, parseCell, rateFor, runCheck, surfaceLater, xwLimits,
  type AtfmData, type AtfmRow, type CheckInput, type DecisionLabels,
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

/** AADC feed: `n[i]` flights per 15-min bucket from 11:00; flights before `airborneUntil` are airborne. */
function demand(n: number[], airborneUntil = '1100') {
  const buckets = n.map((k, i) => {
    const ms = T('1100') + i * 15 * 60_000;
    const hhmm = new Date(ms).toISOString().slice(11, 16).replace(':', '');
    const air = ms < T(airborneUntil);
    // ETAs spread evenly over the 15 minutes
    const at = (j: number) => new Date(ms + Math.floor((j * 15) / Math.max(1, k)) * 60_000).toISOString().slice(11, 16).replace(':', '');
    const flights = Array.from({ length: k }, (_, j) => ({ acid: `T${i}${j}`, type: 'A320', origin: j % 2 ? 'CYOW' : 'KBOS', etd: `${air ? 'E' : 'P'}30/1000`, destination: 'CXXX', eta: `E30/${at(j)}`, ete: '60', departureCenter: j % 2 ? 'CZY' : 'ZBW', majorAirline: 'ACA' }));
    const counts = [{ type: 'STATUS', name: 'Flight Active', count: String(air ? k : 0) }, { type: 'STATUS', name: 'Departing', count: String(air ? 0 : k) }];
    return { day: 30, time: hhmm, counts, flights };
  });
  return parseAadc({ name: 'CXXX', dateTime: '301100', month: 11, day: 30, year: 2026, defaultAarRate: 34, control: 'No GDP', rates: Array(16).fill(34), fixes: [], timeBuckets: buckets }, REF);
}

const metar = (s: string) => parseMetar(`METAR CXXX ${s}`, REF);
const taf = (s: string) => parseTaf(`TAF CXXX 301040Z 3011/0111 ${s}`, REF);
const input = (over: Partial<CheckInput> = {}): CheckInput => ({
  icao: 'CXXX', data: DATA, now: T('1105'), hours: 4, arr: ['09L', '09R'], dep: ['09L', '09R'],
  metar: metar('301100Z 09010KT P6SM FEW050 M02/M08 A3000'), metarFresh: true, taf: taf('09010KT P6SM FEW050'), rvrFt: null,
  surfaceNow: () => 'dry', hdg: r => HDG[r] ?? null, closed: () => false, vigie: { contam: 10, tail: 5 },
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
    expect(surfaceLater('wet', ['-SN'])).toBe('contam');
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
  it('uses the airport’s own values or the MATS chart (reduced in low visibility); a missing contaminated value comes from Vigie', () => {
    expect(xwLimits(DATA, 'CYYY', 0.5, null, 10)).toMatchObject({ dry: 28, wet: 18, contam: 8, contamFromVigie: false });
    expect(xwLimits(DATA, 'CXXX', 3, null, 10)).toMatchObject({ dry: 22, wet: 12, contam: 10, lowVis: false });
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
    expect(rateFor(AP, dual, dual.use[0], 'vmc', true)).toMatchObject({ lo: 18, hi: 20, winter: { label: 'storm' } });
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

const LABELS: DecisionLabels = {
  fields: ['Date', 'Airport', 'Time', 'Constraints', 'Config', 'AAR', 'Options', 'D>C', 'TMI', 'Tier', 'Rate', 'Hold', 'Start/End', 'Popup', 'Revision', 'Hotline'],
  yes: 'Yes', no: 'No', marginally: 'Marginally', continuously: 'Continuously',
  tmi: t => t, option: o => o, revision: r => r, cat: c => String(c), time: ms => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z',
  date: ms => new Date(ms).toISOString().slice(0, 10), none: 'none', hold: (m, a, b) => `Yes, up to ${m} min ${a}-${b}`, rateList: s => s,
};

describe('capacity check', () => {
  it('finds no excess when demand stays under the rate', () => {
    const r = runCheck(input())!;
    expect(r.row?.id).toBe('DUAL');
    expect(r.hours).toHaveLength(4);
    expect(r.hours[0]).toMatchObject({ demand: 20, faa: 34, blocked: [] });
    expect(r.hours[0].plan).toMatchObject({ lo: 40, hi: 44, col: 'visual' });
    expect(r.assessment).toMatchObject({ tmi: 'none', demandGtCap: 'no', advisory: false, gs: { indicated: false } });
  });
  it('calls a one-hour spike that clears with short holding "holding", with an advisory', () => {
    // 12:00–13:00: 48 flights at a 40/h rate (8 over); later hours light
    const n = [5, 5, 5, 5, 12, 12, 12, 12, 4, 4, 4, 4, 4, 4, 4, 4];
    const r = runCheck(input({ demand: demand(n) }))!;
    const a = r.assessment!;
    expect(a.overHours).toEqual([1]);
    expect(a.sustained).toBe(false);
    expect(a.model.maxDelay).toBeGreaterThanOrEqual(8);
    expect(a.model.maxDelay).toBeLessThanOrEqual(18);
    expect(a.recovers).toBe(true);
    expect(a.tmi).toBe('holding');
    expect(a.advisory).toBe(true);
    expect(a.demandGtCap).toBe('marginally');
  });
  it('calls two hours over the top of the range "continuously" → GDP, with the tier holding enough ground flights', () => {
    const n = [5, 5, 5, 5, 13, 13, 13, 13, 13, 13, 13, 13, 4, 4, 4, 4];
    const r = runCheck(input({ demand: demand(n), tiers: [{ name: 'T1', scope: 'CZY' }, { name: 'T2', scope: 'CZY ZBW' }] }))!;
    const a = r.assessment!;
    expect(a.overHours).toEqual([1, 2]);
    expect(a.overHiHours).toEqual([1, 2]);
    expect(a).toMatchObject({ sustained: true, continuous: true, tmi: 'gdp', demandGtCap: 'continuously', excessMin: 120 });
    expect(a.excess).toBe(24); // (52 − 40) × 2
    expect(a.tier).toMatchObject({ name: 'T1', ground: 48 }); // 6 of 13 flights per quarter come from CZY
    const txt = decisionText('CXXX', r, LABELS);
    expect(txt).toContain('• Airport: CXXX');
    expect(txt).toContain('• D>C: Yes (Continuously)');
    expect(txt).toContain('• TMI: gdp');
    expect(txt).toContain('• Tier: T1');
    expect(txt.split('\n')).toHaveLength(16);
  });
  it('moves to the best usable configuration when the crosswind blocks the selected one, and indicates a GS when no runway is usable', () => {
    // 12:00 onwards: 18025KT — 25 kt across 09L/09R (limit 22 dry), straight down runway 18
    const t = taf('09010KT P6SM FEW050 FM301200 18025KT P6SM FEW050');
    const r = runCheck(input({ taf: t }))!;
    expect(r.hours[1].blocked).toEqual(['xw']);
    expect(r.hours[1].plan?.row.id).toBe('S18');
    expect(r.hours[1].rwys.find(c => c.rwy === '09L')).toMatchObject({ cross: 25, limit: 22, over: true });
    expect(r.assessment!.configChange).toBe(true);
    // wind at 45° on every runway: 36 kt → 25 kt across every runway
    const r2 = runCheck(input({ taf: taf('09010KT P6SM FEW050 FM301200 13536KT P6SM FEW050') }))!;
    expect(r2.hours[1].plan).toBeNull();
    expect(r2.assessment!.gs).toMatchObject({ indicated: true, reasons: ['noRunway'] });
    expect(r2.assessment!.tmi).toBe('gs');
    expect(r2.assessment!.hotline).toBe(true);
  });
  it('uses the closures and the CAT II/III column', () => {
    const r = runCheck(input({ closed: rwy => rwy === '09L' }))!;
    expect(r.hours[0].blocked).toEqual(['closed']);
    const fog = runCheck(input({ metar: metar('301100Z 09005KT 1/8SM FG VV001 M02/M02 A3000'), taf: taf('09005KT 1/8SM FG VV001') }))!;
    expect(fog.hours[0].wx.cat).toBe('cat3');
    expect(fog.hours[0].plan).toMatchObject({ lo: 8, col: 'cat3' });
    const seg = runCheck(input({ arr: ['09R'], dep: ['09L'], metar: metar('301100Z 09005KT 1/8SM FG VV001 M02/M02 A3000'), taf: taf('09005KT 1/8SM FG VV001') }))!;
    expect(seg.hours[0].blocked).toEqual(['cat']);
    expect(seg.hours[0].plan?.row.id).toBe('DUAL');
  });
  it('flags airborne inventory that alone exceeds acceptable holding (GS criterion)', () => {
    // 30 flights already airborne for 11:15–11:30 at 40/h
    const n = [0, 30, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2];
    const r = runCheck(input({ demand: demand(n, '1145') }))!;
    expect(r.assessment!.airborneOnly.maxDelay).toBeGreaterThan(18);
    expect(r.assessment!.gs.reasons).toContain('airborne');
    expect(r.assessment!.tmi).toBe('gs');
  });
  it('honours a manual row and the winter switch', () => {
    const r = runCheck(input({ rowId: 'SEG-B', winter: 'on' }))!;
    expect(r.manual).toBe(true);
    expect(r.row?.id).toBe('SEG-B');
    expect(r.hours[0].plan).toMatchObject({ lo: 18, hi: 20, winter: { label: 'storm' } });
    expect(runCheck({ ...input(), icao: 'CZZZ' })).toBeNull();
  });
});
