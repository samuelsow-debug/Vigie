// GDP model on AADC flights. Inputs are constructed (record layout as verified live on 2026-11-30) so every
// slot and delay can be checked by hand. The ATFMPM tiers are NOT in this repository; scopes here are invented examples.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { flightState, impactOf, modelGdp, modelPeriods, parseScope, parseTiers, type GdpParams } from '../shared/gdp';

type F = { acid: string; etd: string; eta: string; c: string; o?: string; al?: string };
const st = (fl: F[]) => {
  const s = { Arrived: 0, 'Flight Active': 0, Departing: 0, 'Past Dept Time': 0, 'EDCT Issued': 0, Irregular: 0 };
  for (const f of fl) { const k = flightState(f); if (k === 'arrived') s.Arrived++; else if (k === 'airborne') s['Flight Active']++; else s.Departing++; }
  return Object.entries(s).map(([name, count]) => ({ type: 'STATUS', name, count: String(count) }));
};
function aadc(groups: Record<string, F[]>, control = 'No GDP') {
  return parseAadc({
    name: 'CYUL', dateTime: '301130', month: 11, day: 30, year: 2026, defaultAarRate: 32, control, rates: Array(16).fill(32), fixes: [],
    timeBuckets: Object.entries(groups).map(([time, fl]) => ({
      day: 30, time, counts: st(fl),
      flights: fl.map(f => ({ acid: f.acid, type: 'A320', origin: f.o ?? 'CYYZ', etd: f.etd, destination: 'CYUL', eta: f.eta, ete: '60', departureCenter: f.c, majorAirline: f.al ?? 'ACA' })),
    })),
  }, new Date('2026-11-30T11:30:00Z'));
}
const T = (hhmm: string) => Date.parse(`2026-11-30T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);
const scope = parseScope('CZY CZU ZNY ZBW CZM'); // example scope, not a published tier
const base = (over: Partial<GdpParams> = {}): GdpParams => ({ start: T('1200'), end: T('1300'), rates: [4], afterRate: () => 60, popups: 0, scope, now: T('1130'), ...over });

describe('scope', () => {
  it('reads centres, origin airports and ALL', () => {
    const s = parseScope('CZY CYOW CYTZ');
    expect([...s.centers]).toEqual(['CZY']);
    expect([...s.airports]).toEqual(['CYOW', 'CYTZ']);
    const all = parseScope('ALL CONTINENTAL US AND CANADA');
    expect(all.all).toBe(true);
    expect(all.centers.size).toBe(27);
    expect(all.unknown).toEqual([]);
    expect(parseScope('CZY ZZ9 TIER').unknown).toEqual(['ZZ9', 'TIER']);
    expect([...parseScope('KBOS').airports]).toEqual(['KBOS', 'BOS']);
  });
  it('reads flight state from the time prefixes (E departure = airborne)', () => {
    expect(flightState({ etd: 'A30/1000', eta: 'A30/1100' })).toBe('arrived');
    expect(flightState({ etd: 'E30/1000', eta: 'E30/1200' })).toBe('airborne');
    expect(flightState({ etd: 'A30/1000', eta: 'E30/1200' })).toBe('airborne');
    expect(flightState({ etd: 'P30/1100', eta: 'E30/1200' })).toBe('ground');
    expect(flightState({ etd: 'L30/1100', eta: 'L30/1200' })).toBe('ground');
  });
});

describe('model', () => {
  it('rations slots by original ETA; exempt flights use capacity first', () => {
    const d = aadc({ '1200': [
      { acid: 'G1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' },
      { acid: 'G2', etd: 'P30/1101', eta: 'E30/1200', c: 'CZU' },
      { acid: 'G3', etd: 'P30/1102', eta: 'E30/1200', c: 'ZNY' },
      { acid: 'AIR', etd: 'A30/1000', eta: 'E30/1200', c: 'CZY' },
    ], '1215': [{ acid: 'OUT', etd: 'P30/1000', eta: 'E30/1215', c: 'ZLA' }] });
    const r = modelGdp(d, base());
    expect(r.controlled).toBe(3);
    expect(r.exempt).toEqual({ arrived: 0, airborne: 1, scope: 1 });
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    // slots 1200 (AIR), 1215 (OUT), then 1230, 1245 and 1300 (after the end, at the after-program rate)
    expect([byId.G1.slot, byId.G2.slot, byId.G3.slot]).toEqual([T('1230'), T('1245'), T('1300')]);
    expect([byId.G1.delay, byId.G2.delay, byId.G3.delay]).toEqual([30, 45, 60]);
    expect(byId.G1.edct).toBe(T('1130'));
    expect(r.totalDelay).toBe(135);
    expect(r.avgDelay).toBe(45);
    expect(r.maxDelay).toBe(60);
    expect(r.spill).toBe(1);
    expect(impactOf(r.avgDelay)!.name).toBe('High');
    expect(r.warnings.map(w => w.code)).toContain('spill');
    expect(r.warnings.map(w => w.code)).not.toContain('statusDiff');
    expect(r.byCenter.map(g => g.name)).toEqual(['ZNY', 'CZU', 'CZY']);
  });

  it('runs from and to any minute, with one rate per clock hour', () => {
    // program 1215–1345: 1200 hour at 4/h (slots 1215, 1230, 1245), 1300 hour at 2/h (1300, 1330), then the after rate
    const d = aadc({ '1200': [
      { acid: 'A', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' },
      { acid: 'B', etd: 'P30/1100', eta: 'E30/1215', c: 'CZY' },
      { acid: 'C', etd: 'P30/1100', eta: 'E30/1220', c: 'CZY' },
      { acid: 'D', etd: 'P30/1100', eta: 'E30/1225', c: 'CZY' },
      { acid: 'E', etd: 'P30/1100', eta: 'E30/1240', c: 'CZY' },
    ] });
    const r = modelGdp(d, base({ start: T('1215'), end: T('1345'), rates: [4, 2] }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect(byId.A.controlled).toBe(false); // before the start
    expect([byId.B.slot, byId.C.slot, byId.D.slot, byId.E.slot]).toEqual([T('1215'), T('1230'), T('1245'), T('1300')]);
    expect(byId.E.delay).toBe(20);
    expect(r.hours.map(h => h.rate)).toEqual([4, 2]);
  });

  it('holds pop-up slots back evenly', () => {
    const d = aadc({ '1200': [{ acid: 'G1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }, { acid: 'G2', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }] });
    const r = modelGdp(d, base({ popups: 2 }));
    // rate 4 with 2 held back: slots :00 and :30 remain
    expect(r.flights.map(f => f.slot)).toEqual([T('1200'), T('1230')]);
  });

  it('holds back a share of each hour\'s rate for the Low / Medium / High pop-up levels', () => {
    const d = aadc({ '1200': [{ acid: 'G1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }, { acid: 'G2', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }] });
    // 50 % of a rate of 4 = 2 held back, same as above; the count follows the hour's rate
    expect(modelGdp(d, base({ popupShare: 0.5 })).flights.map(f => f.slot)).toEqual([T('1200'), T('1230')]);
    expect(modelGdp(d, base({ popupShare: 0.1 })).flights.map(f => f.slot)).toEqual([T('1200'), T('1215')]); // round(0.4) = 0
    expect(modelGdp(d, base({ popupShare: 0.1 })).warnings.map(w => w.code)).not.toContain('noPopups');
  });

  it('uses the hourly program rates and leaves flights before the start alone', () => {
    const fl = (i: number, hh: string): F => ({ acid: `F${i}`, etd: 'P30/1000', eta: `E30/${hh}`, c: 'CZU' });
    const d = aadc({ '1145': [fl(0, '1150')], '1200': [fl(1, '1200'), fl(2, '1200'), fl(3, '1200')], '1300': [fl(4, '1300')] });
    const r = modelGdp(d, base({ end: T('1400'), rates: [2, 6] }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect(byId.F0.controlled).toBe(false);
    expect(byId.F0.slot).toBeNull();
    // hour 12: rate 2 → 1200, 1230; hour 13: rate 6 → 1300 …
    expect([byId.F1.slot, byId.F2.slot, byId.F3.slot, byId.F4.slot]).toEqual([T('1200'), T('1230'), T('1300'), T('1310')]);
    expect(r.hours.map(h => [h.rate, h.demand, h.planned])).toEqual([[2, 3, 2], [6, 1, 2]]);
  });

  it('flags an existing GDP, a program past the data and codes with no traffic', () => {
    const d = aadc({ '1200': [{ acid: 'G1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }] }, 'GDP');
    const r = modelGdp(d, base({ end: T('2300'), scope: parseScope('CZY ZBW') }));
    const codes = r.warnings.map(w => w.code);
    expect(codes).toEqual(expect.arrayContaining(['existing', 'beyondData', 'noTraffic', 'noPopups']));
    expect(r.warnings.find(w => w.code === 'noTraffic')!.x).toBe('ZBW');
  });

  it('builds chart periods with controlled flights at their slot time', () => {
    const d = aadc({ '1200': [
      { acid: 'G1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }, { acid: 'G2', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' },
      { acid: 'AIR', etd: 'E30/1000', eta: 'E30/1200', c: 'CZY' },
    ] });
    const p = base({ rates: [2] });
    const r = modelGdp(d, p);
    const per = modelPeriods(r, p, 60, T('1200'), T('1500'), T('1130'), () => 32);
    expect(per.map(x => [x.total, x.status.active, x.status.edct, x.cap])).toEqual([[2, 1, 1, 2], [1, 0, 1, 32], [0, 0, 0, 32]]);
  });
});

describe('impact and tiers', () => {
  it('classifies the rounded average', () => {
    expect(impactOf(10.4)!.name).toBe('Nil');
    expect(impactOf(10.6)!.name).toBe('Low');
    expect(impactOf(14.4)!.name).toBe('Low');
    expect(impactOf(44.6)!.name).toBe('High');
    expect(impactOf(null)).toBeNull();
  });
  it('accepts tiers as pairs or objects and rejects bad input', () => {
    expect(parseTiers({ CYUL: [['Tier 1', 'CZY CZU'], { name: 'Tier 2', scope: 'CZY ZBW' }] })).toEqual({ CYUL: [{ name: 'Tier 1', scope: 'CZY CZU' }, { name: 'Tier 2', scope: 'CZY ZBW' }] });
    expect(() => parseTiers([])).toThrow();
    expect(() => parseTiers({ cyul: [] })).toThrow();
    expect(() => parseTiers({ CYUL: [42] })).toThrow();
  });
});

describe('typed times (GDP model)', () => {
  it('reads clock times typed by hand', async () => {
    const { parseClock } = await import('../shared/tz');
    expect(parseClock('1430')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('14:30')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('14h30')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock(' 1430Z ')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('930')).toEqual({ day: null, h: 9, m: 30 });
    expect(parseClock('14')).toEqual({ day: null, h: 14, m: 0 });
    expect(parseClock('04/1430')).toEqual({ day: 4, h: 14, m: 30 });
    expect(parseClock('04 1430')).toEqual({ day: 4, h: 14, m: 30 });
    expect(parseClock('041430')).toEqual({ day: 4, h: 14, m: 30 });
    for (const bad of ['', '2460', '1475', '25', 'abc', '32/1200', '1430x']) expect(parseClock(bad)).toBeNull();
  });
});
