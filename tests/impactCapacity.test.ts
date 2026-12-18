import { describe, expect, it } from 'vitest';
import type { DemandAirport } from '../shared/aadc';
import { blankRow, day, type Sheet } from '../src/cpt';
import { traffic, type Summary } from '../src/overview';
import { makeSlots, Q, simulateFlow } from '../src/shift/impactCapacity';

const start = Date.parse('2026-12-18T17:00Z');
const at = (i: number) => start + i * Q;
const iso = (i: number) => new Date(at(i)).toISOString();
const counts = [16, 12, 8, 8, 8, 8, 10, 11];
function feed(): DemandAirport {
  return {
    icao: 'CYYZ', updated: iso(0), defaultAar: 70, control: null, totalFlights: null, cancelled: null, fixes: [],
    rates: [0, 4].map(i => ({ start: iso(i), aar: 48 })),
    buckets: counts.map((total, i) => ({
      start: iso(i), total, fix: {}, center: {}, flights: [], raw: {},
      status: { arrived: 0, active: total - 2, edct: 0, pastDept: 0, departing: 2, irregular: 0 },
    })),
  };
}
const summary = {
  v: { icao: 'CYYZ' }, includeDemand: true,
  d: traffic({ ok: true, covered: true, data: feed(), fetchedAt: iso(0) }, {}, start, false),
} as Summary;
const slots = () => makeSlots(summary, feed(), {}, undefined, start, 8, start);
const plan = (name: string, mode: string, fromZ: string, untilZ: string, aar: string, dep: string) =>
  ({ ...blankRow(), plan: name, mode, fromZ, untilZ, aar, dep });
const sheet: Sheet = {
  date: day(start), reviewed: at(-1),
  rows: [
    plan('Ops Normal', 'LODO', '1130', '1200', '31', '48'),
    plan('Plan 995', 'Dual', '1300', '1430', '48', '48'),
    plan('LODO+15 1430', 'LODO+15', '1430', '1900', '48', '36'),
  ],
};

describe('independent 15-minute impact inputs', () => {
  it('uses one aligned demand bucket and the published hourly AAR, including true zeroes', () => {
    const data = feed();
    data.buckets[0].total = data.buckets[0].status.active = 0;
    data.rates[0].aar = 0;
    data.rates[1].aar = null;
    const result = makeSlots(summary, data, { base: 36 }, undefined, start, 9, start);
    expect(result[0]).toMatchObject({ demand: 0, active: 0, fsm: 0, manual: 36 });
    expect(result[3]).toMatchObject({ demand: 8, active: 6, fsm: 0 });
    expect(result[4]).toMatchObject({ demand: 8, fsm: null, manual: 36 });
    expect(result[8]).toMatchObject({ demand: null, active: null, fsm: null });
    expect(simulateFlow(result, 'fsm').rows[4].cap).toBeNull();
  });

  it('rejects missing, duplicate, malformed and off-grid publications independently', () => {
    const data = feed();
    data.buckets.splice(0, 1);
    data.buckets.push(data.buckets[0]);
    data.buckets[1].start = iso(2.5);
    data.buckets[2].total = -1;
    data.rates.push(data.rates[0]);
    const result = makeSlots(summary, data, {}, undefined, start, 5, start);
    for (const r of result.slice(0, 4)) expect(r).toMatchObject({ demand: null, active: null, fsm: null });
    expect(result[4]).toMatchObject({ demand: 8, fsm: 48, manual: null });
    expect(makeSlots(summary, data, {}, undefined, start + 1, 2, start)).toEqual([]);
  });

  it('withholds stale, unavailable, out-of-scope and wrong-station AADC without suppressing local plans', () => {
    const check = (row?: Summary, data = feed()) =>
      makeSlots(row, data, { base: 33 }, sheet, start, 1, start)[0];
    const missing = { demand: null, active: null, fsm: null, manual: 33, cpt: 48 };
    expect(check()).toMatchObject(missing);
    expect(check({ ...summary, includeDemand: false })).toMatchObject(missing);
    for (const patch of [{ available: false }, { covered: false }, { stale: true }, { fetchedAt: iso(-1) }])
      expect(check({ ...summary, d: { ...summary.d, ...patch } })).toMatchObject(missing);
    expect(check(summary, { ...feed(), icao: 'CYUL' })).toMatchObject(missing);
    expect(check(summary, { ...feed(), updated: iso(-1) })).toMatchObject(missing);
  });

  it('weights minute-level local changes, preserving gaps and local precedence', () => {
    const periods = [
      { from: iso(0), to: iso(1.5), rate: 30 },
      { from: iso(0.5), to: iso(1), rate: 41 },
    ];
    const run = (base?: number) => makeSlots(summary, feed(), { base, periods }, undefined, start, 3, start);
    expect(run().map(r => r.manual)).toEqual([35.5, null, null]);
    expect(run(40).map(r => r.manual)).toEqual([35.5, 35, 40]);
    expect(simulateFlow(run(), 'manual').rows.map(r => r.cap)).toEqual([8.875, null, null]);
  });

  it('respects the CYYZ CPT hole and preserves mode and DEP switches even with unchanged AAR', () => {
    const result = makeSlots(undefined, undefined, {}, sheet, at(-22), 13, start);
    expect(result[1]).toMatchObject({ cpt: 31, dep: 48, plan: 'Ops Normal · LODO' });
    for (const r of result.slice(2, 6)) expect(r).toMatchObject({ cpt: null, dep: null, plan: null });
    expect(result[11]).toMatchObject({ cpt: 48, dep: 48, plan: 'Plan 995 · Dual' });
    expect(result[12]).toMatchObject({ cpt: 48, dep: 36, plan: 'LODO+15 1430 · LODO+15' });
  });

  it('requires a reviewed, valid, matching-day CPT plan covering the whole bin', () => {
    const read = (s: Sheet, i = 0) => makeSlots(summary, feed(), {}, s, at(i), 2, start).map(r => r.cpt);
    expect(read({ ...sheet, reviewed: undefined })).toEqual([null, null]);
    expect(read({ ...sheet, date: day(at(96)) }, 96)).toEqual([null, null]);
    expect(read({ ...sheet, rows: [...sheet.rows, sheet.rows[2]] })).toEqual([null, null]);
    const rows = [plan('A', 'Dual', '1701', '2400', '0', '40')];
    expect(read({ ...sheet, rows })).toEqual([null, 0]);
    expect(read({ ...sheet, rows }, 27)).toEqual([0, null]);
  });
});

describe('fluid arrivals, no initial queue', () => {
  it('matches CYYZ 1700–1900Z at AAR48 and a temporary AAR36 through 1800Z', () => {
    const inputs = slots();
    const baseline = simulateFlow(inputs, 'fsm');
    const trial = simulateFlow(inputs, 'fsm', { from: start, until: at(4), aar: 36 });
    expect(baseline).toMatchObject({ complete: true, peak: 4, peakAt: at(1), clearAt: at(3) });
    expect(trial).toMatchObject({ complete: true, peak: 10, peakAt: at(2), clearAt: at(6) });
    expect(baseline.rows.map(r => r.queue)).toEqual([4, 4, 0, 0, 0, 0, 0, 0]);
    expect(trial.rows.map(r => r.queue)).toEqual([7, 10, 9, 8, 4, 0, 0, 0]);
    expect(trial.rows.map(r => r.excess)).toEqual([7, 3, 0, 0, 0, 0, 0, 0]);
    expect(inputs).toEqual(slots());
  });

  it('keeps fractional capacities and tracks the last recovery across repeated peaks', () => {
    const base = slots();
    const inputs = [9, 5, 9, 6, 7].map((demand, i) => ({ ...base[i], demand, cpt: 31 }));
    const result = simulateFlow(inputs, 'cpt');
    expect(result.rows.map(r => r.cap)).toEqual([7.75, 7.75, 7.75, 7.75, 7.75]);
    expect(result.rows.map(r => r.queue)).toEqual([1.25, 0, 1.25, 0, 0]);
    expect(result).toMatchObject({ peak: 1.25, peakAt: at(1), clearAt: at(4) });
    expect(simulateFlow(inputs.slice(0, 3), 'cpt').clearAt).toBeNull();
    expect(simulateFlow(inputs.slice(3), 'cpt')).toMatchObject({ peak: 0, peakAt: null, clearAt: null });
    const decimal = [0.2, 63.8].map((cpt, i) => ({ ...base[i], demand: 8, cpt }));
    expect(simulateFlow(decimal, 'cpt')).toMatchObject({ peak: 7.95, clearAt: at(2) });
  });

  it('does not restart the queue after missing demand, a missing rate, or disconnected bins', () => {
    const incomplete = { complete: false, peak: null, peakAt: null, clearAt: null };
    expect(simulateFlow([], 'fsm')).toMatchObject(incomplete);
    for (const patch of [{ demand: null }, { fsm: null }, { demand: NaN }, { at: at(3) }]) {
      const input = slots();
      Object.assign(input[1], patch);
      const result = simulateFlow(input, 'fsm');
      expect(result).toMatchObject(incomplete);
      expect(result.rows[0].queue).toBe(4);
      expect(result.rows.slice(1).every(r => r.queue == null)).toBe(true);
      expect(result.rows[2]).toMatchObject({ rate: 48, cap: 12, excess: 0 });
    }
    expect(simulateFlow([slots()[0], slots()[2]], 'fsm')).toMatchObject(incomplete);
  });

  it('overrides only the trial interval, allows zero, and ignores invalid scenarios', () => {
    const inputs = slots().slice(0, 3);
    const test = { from: at(1), until: at(2), aar: 0 };
    expect(simulateFlow(inputs, 'fsm', test).rows.map(r => r.rate)).toEqual([48, 0, 48]);
    for (const patch of [{ aar: NaN }, { aar: -1 }, { aar: 501 }, { from: at(2) }, { until: Infinity }])
      expect(simulateFlow(inputs, 'fsm', { ...test, ...patch })).toEqual(simulateFlow(inputs, 'fsm'));
  });
});
