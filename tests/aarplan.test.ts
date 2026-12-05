// User arrival rates by period (1.39) — invented airport, rates and demand.
import { describe, expect, it } from 'vitest';
import { analyse, capacityBetween, hasOwnRate, liveRatePeriods, ownRateAt, periods, rateAt, type DemandAirport } from '../shared/aadc';

const T = (hhmm: string) => Date.UTC(2026, 11, 5, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)));
const iso = (hhmm: string) => new Date(T(hhmm)).toISOString();
const emptyStatus = () => ({ arrived: 0, active: 0, edct: 0, pastDept: 0, departing: 0, irregular: 0 });

/** 1200–1759Z, 10 arrivals per 15 min (40/h); FAA AAR 40 every hour, 36 from 1600Z. */
function airport(): DemandAirport {
  const buckets = [];
  for (let t = T('1200'); t < T('1800'); t += 15 * 60_000) buckets.push({ start: new Date(t).toISOString(), status: { ...emptyStatus(), departing: 10 }, raw: {}, total: 10, fix: {}, center: {}, flights: [] });
  const rates = [];
  for (let h = T('1200'); h < T('1800'); h += 3600_000) rates.push({ start: new Date(h).toISOString(), aar: h >= T('1600') ? 36 : 40 });
  return { icao: 'TEST', updated: null, control: null, defaultAar: 40, rates, buckets, totalFlights: null, cancelled: null, fixes: [] };
}

describe('own arrival rates by period', () => {
  const d = airport();
  const plan = { base: 38, periods: [
    { from: iso('1330'), to: iso('1500'), rate: 30 },
    { from: iso('1400'), to: iso('1430'), rate: 20 }, // overlaps: the later start wins from its start
  ] };

  it('no own rate: the FAA AAR', () => {
    expect(hasOwnRate({})).toBe(false);
    expect(hasOwnRate(null)).toBe(false);
    expect(rateAt(d, {}, T('1615'))).toBe(36);
    expect(periods(d, 60, {}).map(p => p.cap)).toEqual([40, 40, 40, 40, 36, 36]);
  });

  it('a single number still works as before (one rate for all hours)', () => {
    expect(periods(d, 60, 33).map(p => p.cap)).toEqual([33, 33, 33, 33, 33, 33]);
  });

  it('a period wins over the single rate; the later start wins where periods overlap; elsewhere the single rate', () => {
    expect(ownRateAt(plan, T('1200'))).toBe(38);
    expect(ownRateAt(plan, T('1329'))).toBe(38);
    expect(ownRateAt(plan, T('1330'))).toBe(30);
    expect(ownRateAt(plan, T('1415'))).toBe(20);
    expect(ownRateAt(plan, T('1430'))).toBe(30);
    expect(ownRateAt(plan, T('1500'))).toBe(38); // the end is exclusive
  });

  it('periods only, no single rate: the FAA AAR outside them', () => {
    const p2 = { periods: [{ from: iso('1600'), to: iso('1700'), rate: 24 }] };
    expect(rateAt(d, p2, T('1559'))).toBe(40);
    expect(rateAt(d, p2, T('1600'))).toBe(24);
    expect(rateAt(d, p2, T('1700'))).toBe(36);
  });

  it('capacity counts each rate for the minutes it is in force', () => {
    // 1300–1400: 30 min at 38 + 30 min at 30 = 34
    expect(capacityBetween(d, plan, T('1300'), T('1400'))).toBe(34);
    // 1400–1500: 30 min at 20 + 30 min at 30 = 25
    expect(capacityBetween(d, plan, T('1400'), T('1500'))).toBe(25);
    // 15-minute bin inside the overlap
    expect(capacityBetween(d, plan, T('1400'), T('1415'))).toBe(5);
    // a period ending at 1310 inside an hour, FAA elsewhere
    const p3 = { periods: [{ from: iso('1200'), to: iso('1310'), rate: 60 }] };
    expect(capacityBetween(d, p3, T('1300'), T('1400'))).toBeCloseTo(10 + 40 * 50 / 60, 3);
  });

  it('hourly and 15-minute demand periods use those capacities; the FAA AAR line is kept apart', () => {
    const hrs = periods(d, 60, plan);
    expect(hrs.map(p => p.cap)).toEqual([38, 34, 25, 38, 38, 38]);
    expect(hrs.map(p => p.faaCap)).toEqual([40, 40, 40, 40, 36, 36]);
    expect(hrs.map(p => p.over)).toEqual([2, 6, 15, 2, 2, 2]);
    const q = periods(d, 15, plan).filter(p => p.start >= iso('1400') && p.start < iso('1500')).map(p => p.cap);
    expect(q).toEqual([5, 5, 7.5, 7.5]);
  });

  it('analysis over a frame adds the capacities and queues at them', () => {
    const a = analyse(d, T('1300'), T('1500'), plan);
    expect(a.capacity).toBe(59);
    expect(a.demand).toBe(80);
    expect(a.overHours.length).toBe(2);
    expect(a.queue.max).toBe(21);
  });

  it('periods that ended more than 12 h ago are dropped from the editor', () => {
    const list = [{ from: iso('0000'), to: iso('0100'), rate: 30 }, { from: iso('1300'), to: iso('1400'), rate: 30 }];
    expect(liveRatePeriods(list, T('1259'))).toHaveLength(2);
    expect(liveRatePeriods(list, T('1301'))).toHaveLength(1);
  });
});
