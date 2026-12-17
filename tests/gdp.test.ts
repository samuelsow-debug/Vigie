// GDP model on AADC flights. Inputs are constructed (record layout as verified live on 2026-11-30) so every
// slot and delay can be checked by hand. The ATFMPM tiers are NOT in this repository; scopes here are invented examples.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { calibratePopups, flightState, impactOf, modelGdp, modelPeriods, parseScope, parseTiers, tierFamily, type GdpParams } from '../shared/gdp';
import { etaKey } from '../shared/etaLog';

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
const scope = parseScope('CZY CZU ZNY ZBW ZOB'); // invented scope (checked against the sealed tiers: it is none of them)
// now = 0930, before every ETD in these fixtures (time-outs are tested on their own)
const base = (over: Partial<GdpParams> = {}): GdpParams => ({ start: T('1200'), end: T('1300'), rates: [4], afterRate: () => 60, popups: 0, scope, now: T('0930'), ...over });

describe('scope', () => {
  it('reads centres, origin airports and ALL', () => {
    const s = parseScope('CZY CYOW CYTZ');
    expect([...s.centers]).toEqual(['CZY']);
    expect([...s.airports]).toEqual(['CYOW', 'CYTZ']);
    const all = parseScope('ALL CANADA AND CONTINENTAL US');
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
  it('an individual exemption occupies a slot without receiving ground delay or changing demand', () => {
    const d = aadc({ '1200': [
      { acid: 'ABC1', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' },
      { acid: 'ABC2', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' },
    ] });
    const r = modelGdp(d, base({ individual: f => f.acid === 'ABC2' }));
    expect(r).toMatchObject({ inWindow: 2, controlled: 1, individual: ['ABC2 CYYZ'], avgDelay: 15 });
    expect(r.flights.find(f => f.acid === 'ABC2')).toMatchObject({ exempt: 'individual', edct: null, controlled: false });
    expect(r.flights.find(f => f.acid === 'ABC1')?.slot).toBe(T('1215'));
    expect(modelGdp(d, base()).controlled).toBe(2);
  });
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

  it('UDP: two pop-ups an hour, reserved where they would land (no delay yet at :15 and :45)', () => {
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

  it('orders controlled flights by schedule (first ETA logged), each at or after the time it can arrive', () => {
    // rate 2: slots 1200 and 1230. A and B can both arrive at 1200; B was logged earlier (scheduled 1140) → B first
    const d = aadc({ '1200': [{ acid: 'A', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }, { acid: 'B', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }] });
    const byEta = Object.fromEntries(modelGdp(d, base({ rates: [2] })).flights.map(f => [f.acid, f]));
    expect([byEta.A.slot, byEta.B.slot]).toEqual([T('1200'), T('1230')]); // same ETA: call sign order
    const r = modelGdp(d, base({ rates: [2], orderEta: { [etaKey('B', 'CYYZ')]: T('1140') } }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect([byId.B.slot, byId.A.slot]).toEqual([T('1200'), T('1230')]);
    expect([byId.B.orderSrc, byId.A.orderSrc]).toEqual(['log', 'eta']);
    expect([r.byLog, r.byEta]).toEqual([1, 1]);
    // a late flight keeps its place but never gets a slot before it can arrive
    const late = aadc({ '1200': [{ acid: 'L', etd: 'P30/1115', eta: 'E30/1215', c: 'CZY' }, { acid: 'M', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }] });
    const r2 = modelGdp(late, base({ rates: [4], orderEta: { [etaKey('L', 'CYYZ')]: T('1130') } }));
    const b2 = Object.fromEntries(r2.flights.map(f => [f.acid, f]));
    expect([b2.L.slot, b2.L.delay, b2.M.slot, b2.M.delay]).toEqual([T('1215'), 0, T('1200'), 0]);
  });

  it('time-out: a flight past its departure time that has not left arrives no earlier than now + flying time', () => {
    const d = aadc({ '1200': [{ acid: 'TO', etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' }, { acid: 'OK', etd: 'P30/1140', eta: 'E30/1240', c: 'CZY' }] });
    const r = modelGdp(d, base({ now: T('1115') }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect([byId.TO.timedOut, byId.TO.erta]).toEqual([true, T('1215')]); // 1115 + 60 min
    expect(byId.TO.slot).toBe(T('1215'));
    expect(byId.TO.delay).toBe(0);
    expect(byId.TO.edct).toBe(T('1115'));
    expect(byId.OK.timedOut).toBe(false);
    expect(r.timedOut).toBe(1);
    // out of scope or departed: never timed out
    const d2 = aadc({ '1200': [{ acid: 'X', etd: 'S30/0900', eta: 'E30/1200', c: 'ZEU' }] });
    expect(modelGdp(d2, base({ now: T('1115') })).flights[0].erta).toBe(T('1200'));
  });

  it('as of the ADL time: flights that left or landed since count as they were then', () => {
    const d = aadc({ '1200': [
      { acid: 'LATE', etd: 'A30/1045', eta: 'E30/1215', c: 'CZY' }, // left after the ADL time: on the ground then → controlled
      { acid: 'EARLY', etd: 'A30/1000', eta: 'E30/1220', c: 'CZY' }, // already airborne then
      { acid: 'LANDED', etd: 'A30/1030', eta: 'A30/1150', c: 'CZY' }, // landed since, left before the ADL: airborne then
    ] });
    const now = modelGdp(d, base({ now: T('1130') }));
    expect(now.flights.find(f => f.acid === 'LATE')!.exempt).toBe('airborne');
    const r = modelGdp(d, base({ now: T('1130'), asOf: T('1030') }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect([byId.LATE.state, byId.LATE.controlled, byId.LATE.rebuilt]).toEqual(['ground', true, true]);
    expect(byId.EARLY.state).toBe('airborne');
    expect(byId.LANDED.state).toBe('airborne'); // left at the ADL time, landed since
    expect(r.asOf).toBe(T('1030'));
    expect(r.rebuilt).toBe(1); // LATE (LANDED is outside the window)
  });

  it('a program in effect: models from the ETA logged before control and compares with the FSM CTA', () => {
    const d = aadc({ '1200': [
      { acid: 'C1', etd: 'C30/1130', eta: 'C30/1230', c: 'CZY' },
      { acid: 'C2', etd: 'C30/1115', eta: 'C30/1245', c: 'CZY' },
    ] }, 'GDP');
    const r = modelGdp(d, base({ rates: [4], preEta: { [etaKey('C1', 'CYYZ')]: T('1200'), [etaKey('C2', 'CYYZ')]: T('1200') } }));
    const byId = Object.fromEntries(r.flights.map(f => [f.acid, f]));
    expect([byId.C1.eta, byId.C1.cta, byId.C1.ete]).toEqual([T('1200'), T('1230'), 60 * 60_000]);
    expect([byId.C1.slot, byId.C2.slot]).toEqual([T('1200'), T('1215')]);
    expect(r.vsFsm).toMatchObject({ n: 2, within5: 0, within15: 0, meanAbs: 30, fsmAvg: 37.5 });
    expect(r.warnings.map(w => w.code)).toContain('existing');
  });

  it('UDP: a reserved slot sits at the pop-up ETA + the period average delay × the multiplier', () => {
    const fl = (a: string): F => ({ acid: a, etd: 'P30/1100', eta: 'E30/1230', c: 'CZY' });
    const d = aadc({ '1230': [fl('F1'), fl('F2')] });
    // one pop-up in the hour (ETA 1230): average delay of the 1230 period 15 → target 1245 → slot 1245 held
    const r = modelGdp(d, base({ popups: 1 }));
    expect(r.reserved).toEqual([T('1245')]);
    expect(r.flights.map(f => f.slot)).toEqual([T('1230'), T('1300')]);
    expect(r.popups).toEqual([{ hour: T('1200'), reserved: 1, delay: 15, limited: false }]);
    // multiplier 0: the slot at the pop-up ETA itself
    expect(modelGdp(d, base({ popups: 1, targetMult: 0 })).reserved).toEqual([T('1230')]);
    // delay limit below what the pop-up would get: it gets the limit
    expect(modelGdp(d, base({ popups: 1, delayLimit: 10 })).popups[0]).toMatchObject({ delay: 10, limited: true });
    // whole-minute slots at rate 27: 1200, 1202, 1204, 1206, 1208, 1211…
    const r27 = modelGdp(aadc({ '1200': Array.from({ length: 6 }, (_, i) => ({ acid: `R${i}`, etd: 'P30/1100', eta: 'E30/1200', c: 'CZY' })) }), base({ rates: [27] }));
    expect(r27.flights.map(f => (f.slot! - T('1200')) / 60_000)).toEqual([0, 2, 4, 6, 8, 11]);
    expect(r27.bins[0]).toMatchObject({ n: 6 });
    expect(r27.avgAll).toBeCloseTo(31 / 6, 5);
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

describe('after the program and pop-up calibration (1.47)', () => {
  // invented: 8 flights in scope all at 1200, program 1200–1300 at 4/h, nothing else
  const many = aadc({ '1200': Array.from({ length: 8 }, (_, i) => ({ acid: `T${i}`, etd: `P30/11${String(i).padStart(2, '0')}`, eta: 'E30/1200', c: 'CZY' })) });
  it('flights pushed past the end land at the program rate or at the airport AAR, as chosen', () => {
    const prog = modelGdp(many, base({ afterRate: () => 4 }));   // the last program rate continues
    const aar = modelGdp(many, base({ afterRate: () => 60 }));   // the airport's AAR after the end
    expect(prog.maxDelay).toBe(105); // 8th flight: slots 1200,1215,1230,1245 then 1300,1315,1330,1345
    expect(aar.maxDelay).toBe(63);   // then 1300,1301,1302,1303
    expect(prog.avgDelay!).toBeGreaterThan(aar.avgDelay!);
  });
  it('"program rate continues": only the program’s flights take the slots after the end', () => {
    // 6 in scope at 1200 (program 1200–1300 at 4/h) and 8 uncontrolled arrivals due right after the end
    const d = aadc({
      '1200': Array.from({ length: 6 }, (_, i) => ({ acid: `T${i}`, etd: `P30/11${String(i).padStart(2, '0')}`, eta: 'E30/1200', c: 'CZY' })),
      '1300': Array.from({ length: 8 }, (_, i) => ({ acid: `L${i}`, etd: 'A30/1100', eta: 'E30/1300', c: 'ZLA' })),
    });
    const shared = modelGdp(d, base({ afterRate: () => 4 }));                       // later arrivals take the slots first
    const own = modelGdp(d, base({ afterRate: () => 4, afterProgramOnly: true }));  // the program's flights only
    const slots = (r: typeof own) => r.flights.filter(f => f.controlled).map(f => f.slot).sort();
    expect(slots(own).slice(4)).toEqual([T('1300'), T('1315')]);
    expect(own.maxDelay).toBe(75);
    expect(shared.maxDelay).toBeGreaterThan(own.maxDelay); // pushed behind the 8 later arrivals
    expect(own.maxAcid).toBe('T5');
  });
  it('counts controlled flights modelled from a CTA with no ETA from before control, and warns', () => {
    const d = aadc({ '1200': [
      { acid: 'C1', etd: 'P30/1100', eta: 'C30/1230', c: 'CZY' },
      { acid: 'C2', etd: 'P30/1101', eta: 'C30/1245', c: 'CZY' },
      { acid: 'E1', etd: 'P30/1102', eta: 'E30/1200', c: 'CZY' },
    ] }, 'Actual');
    const r = modelGdp(d, base());
    expect(r.ctaNoPre).toBe(2);
    expect(r.warnings.find(w => w.code === 'ctaNoPre')).toMatchObject({ n: 2, x: '3' });
    const withLog = modelGdp(d, base({ preEta: { [etaKey('C1', 'CYYZ')]: T('1200'), [etaKey('C2', 'CYYZ')]: T('1200') } }));
    expect(withLog.ctaNoPre).toBe(0);
    expect(withLog.warnings.map(w => w.code)).not.toContain('ctaNoPre');
  });
  it('as of an earlier time: a flight that left since is modelled from its ETA before control when Vigie has it', () => {
    // left at 1100 with its EDCT (after the as-of time 1030); its airborne ETA 1245 includes the delay it took
    const fl = [{ acid: 'D1', etd: 'A30/1100', eta: 'E30/1245', c: 'CZY' }, { acid: 'C1', etd: 'P30/1130', eta: 'C30/1250', c: 'CZY' }];
    const d = aadc({ '1245': fl }, 'Actual');
    const p = base({ now: T('1130'), asOf: T('1030') });
    const bare = modelGdp(d, p);
    expect(bare.flights.find(f => f.acid === 'D1')).toMatchObject({ eta: T('1245'), state: 'ground', controlled: true, rebuilt: true });
    expect(bare.ctaNoPre).toBe(2); // D1 (left with its EDCT) and C1 (CTA): neither has an ETA from before control
    const withLog = modelGdp(d, { ...p, preEta: { [etaKey('D1', 'CYYZ')]: T('1215'), [etaKey('C1', 'CYYZ')]: T('1220') } });
    expect(withLog.flights.find(f => f.acid === 'D1')).toMatchObject({ eta: T('1215'), controlled: true });
    expect(withLog.ctaNoPre).toBe(0);
    // no program in effect (a proposed program modelled as of its ADL time): flights that left since carry no delay
    const none = modelGdp(aadc({ '1245': [fl[0]] }), p);
    expect(none.ctaNoPre).toBe(0);
    expect(none.warnings.map(w => w.code)).not.toContain('ctaNoPre');
  });
  it('finds the pop-up share whose average delay matches FSM’s (smallest on a tie)', () => {
    const p = base({ afterRate: () => 4 });
    const at = (pct: number) => modelGdp(many, { ...p, popupShare: pct / 100 }).avgDelay!;
    const c = calibratePopups(many, p, at(25))!;
    expect(at(c.pct)).toBeCloseTo(at(25), 6);
    expect(c.pct).toBeLessThanOrEqual(25);
    expect(c.avg).toBeCloseTo(at(25), 6);
    expect(calibratePopups(many, p, 0)!.pct).toBe(0);
    const none = aadc({ '1200': [{ acid: 'X', etd: 'A30/1000', eta: 'E30/1200', c: 'CZY' }] }); // airborne only
    expect(calibratePopups(none, p, 30)).toBeNull();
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

// Invented tiers and invented facility codes: the real ones are not in this repository.
describe('tier family: base tier and what each sub-tier adds (1.50)', () => {
  const tiers = [
    { name: 'Test tier 1', scope: 'QAA QBB' },
    { name: 'Test tier 2.10', scope: 'QAA QBB QCC QDD QEE QFF QGG' },
    { name: 'Test tier 2', scope: 'QAA QBB QCC' },
    { name: 'Test tier 2.2', scope: 'QAA, QBB QCC QDD QEE QFF' },
    { name: 'Test tier 2.1', scope: 'qaa qbb qcc qdd' },
    { name: 'ALL', scope: 'ALL CANADA AND CONTINENTAL US' },
  ];
  it('orders the sub-tiers by number (2.2 before 2.10) and compares each with the one before', () => {
    const f = tierFamily(tiers, 'Test tier 2.2')!;
    expect(f.base.name).toBe('Test tier 2');
    expect(f.base.codes).toEqual(['QAA', 'QBB', 'QCC']);
    expect(f.steps.map(x => [x.label, x.added.join(' ')])).toEqual([['2.1', 'QDD'], ['2.2', 'QEE QFF'], ['2.10', 'QGG']]);
    expect(f.steps.every(x => x.removed.length === 0)).toBe(true);
    expect(f.at).toBe(2);
    expect(f.extra).toEqual(['QDD', 'QEE', 'QFF']);
    expect(f.less).toEqual([]);
  });
  it('the base tier itself: position 0, nothing extra', () => {
    const f = tierFamily(tiers, 'Test tier 2')!;
    expect([f.at, f.extra, f.steps.length]).toEqual([0, [], 3]);
  });
  it('a tier without sub-tiers, an unnumbered tier, or none selected has no family', () => {
    expect(tierFamily(tiers, 'Test tier 1')).toBeNull();
    expect(tierFamily(tiers, 'ALL')).toBeNull();
    expect(tierFamily(tiers, null)).toBeNull();
    expect(tierFamily(tiers, 'Test tier 3.1')).toBeNull();
    expect(tierFamily([{ name: 'Test tier 4.1', scope: 'QAA' }, { name: 'Test tier 4.2', scope: 'QAA QBB' }], 'Test tier 4.2')).toBeNull(); // no base tier 4
  });
  it('a sub-tier that drops a facility says so', () => {
    const f = tierFamily([{ name: 'T 5', scope: 'QAA QBB' }, { name: 'T 5.1', scope: 'QAA QCC' }], 'T 5.1')!;
    expect([f.steps[0].added, f.steps[0].removed, f.extra, f.less]).toEqual([['QCC'], ['QBB'], ['QCC'], ['QBB']]);
  });
});
