import { describe, expect, it } from 'vitest';
import type { DemandAirport } from '../shared/aadc';
import type { Notam, TafGroup } from '../shared/types';
import type { AirportView } from '../src/derive';
import { HOUR, summarize, traffic, upcoming } from '../src/overview';

const start = Date.parse('2026-12-17T23:00Z');
const now = start + HOUR / 4;
const at = (h: number) => new Date(start + h * HOUR).toISOString();
function demand(totals: number[]) {
  return {
    icao: 'CYYZ', defaultAar: 40, rates: [], updated: at(0), control: null, totalFlights: null,
    cancelled: null, fixes: [], buckets: totals.flatMap((total, i) => [0, 1, 2, 3].map(k => ({
      start: at(i + k / 4), total: k ? 0 : total, fix: {}, center: {}, flights: [], raw: {},
      status: { arrived: 0, active: k ? 0 : total, edct: 0, pastDept: 0, departing: 0, irregular: 0 },
    }))),
  } satisfies DemandAirport;
}

function row(options: Partial<AirportView> = {}, stale = false, totals = [25], includeDemand = true) {
  const v = { icao: 'CYYZ', closures: [], attention: [], ...options } as AirportView;
  const feed = (data: unknown) => ({ data, loading: false, lastOk: now, lastAttempt: now, error: null });
  return summarize(v, {
    wx: feed({}), atis: feed({}), notam: feed({ perSite: { CYYZ: { ok: true } } }),
    health: feed({}), outlook: feed({}),
    demand: feed({ airports: { CYYZ: { ok: true, stale, data: demand(totals) } } }),
  }, {}, now, includeDemand);
}

describe('national overview', () => {
  it('uses the current UTC clock hour, including zero, and prorates changes to the AAR', () => {
    const entry = { ok: true, data: demand([0, 45]) };
    const d = traffic(entry, { periods: [{ from: at(0), to: at(.5), rate: 20 }] }, now, false);
    expect(d.rate).toBe(20);
    expect(d.manual).toBe(true);
    expect(d.current).toMatchObject({ total: 0, cap: 30 });
    expect(d.rows[1]).toMatchObject({ start: at(1), total: 45, cap: 40, over: 5 });
  });
  it('distinguishes an incomplete or duplicated hour from zero and never substitutes the next hour', () => {
    const data = demand([25, 42]);
    data.buckets.splice(1, 1);
    expect(traffic({ ok: true, data }, {}, now, false).current).toBeUndefined();
    data.buckets.splice(1, 0, data.buckets[0]);
    expect(traffic({ ok: true, data }, {}, now, false).current).toBeUndefined();
    expect(traffic(undefined, { base: 36 }, now, false)).toMatchObject({ rate: 36, available: false });
  });
  it('suppresses out-of-scope AADC, including excess and gaps, while preserving closures and weather alerts', () => {
    const n = { intervals: [{ start: at(1), end: at(3) }] } as Notam;
    const v = { closures: [n], attention: [{ code: 'LIFR', level: 'crit' }] } as Partial<AirportView>;
    const r = row(v, false, [48, 20, 50], false);
    expect(r.excess).toBe(false);
    expect(r.critical).toBe(true);
    expect(r.missing).not.toContain('AADC');
    expect(row(v, true, [48], false).old).not.toContain('AADC');
    expect(upcoming([r], now, 6).map(c => c.kind)).toEqual(['start', 'end']);
    expect(upcoming([row(v, false, [48, 20, 50])], now, 6).map(c => c.kind)).toEqual(['start', 'demand', 'end']);
  });

  it('excludes stale demand from alerts and labels failed or old copies', () => {
    const r = row({}, true, [45, 20, 55]);
    expect(r.old).toContain('AADC');
    expect(r.excess).toBe(false);
    expect(upcoming([r], now, 6)).toEqual([]);
    expect(traffic({ ok: true, data: demand([35]), fetchedAt: at(0) }, {}, now, false).stale).toBe(true);
    expect(traffic({ ok: true, data: demand([35]) }, {}, now, true).stale).toBe(true);
  });
  it('reports each new run of excess arrivals once, including across midnight', () => {
    const r = row({}, false, [45, 50, 35, 55, 57, 10, 42]);
    expect(r.excess).toBe(true);
    expect(upcoming([r], now, 3).map(c => c.at)).toEqual([at(3)]);
    expect(upcoming([r], now, 6).map(c => c.at)).toEqual([at(3), at(6)]);
  });
  it('keeps critical alerts first and distinguishes missing sources from active issues', () => {
    const r = row({ attention: [{ code: 'STALE', level: 'warn' }, { code: 'CLSD', level: 'warn' }, { code: 'LIFR', level: 'crit' }] });
    expect(r.issues.map(a => a.code)).toEqual(['LIFR', 'CLSD']);
    expect(r.missing).toEqual(['METAR', 'TAF', 'ATIS']);
    expect(r.critical).toBe(true);
  });
  it('orders known closure boundaries and forecast windows, preserving estimates and uncertainty', () => {
    const n = { intervals: [{ start: at(0), end: at(1) }, { start: at(4), end: at(5), estEnd: true }] } as Notam;
    const group = { kind: 'PROB', prob: 30, from: at(2), cat: { cat: 'IFR' } } as TafGroup;
    const r = row({ closures: [n, { ...n, schedule: 'SR-SS', scheduleParsed: false }], taf: { groups: [group] } as AirportView['taf'] });
    const changes = upcoming([r], now, 6);
    expect(changes.map(c => c.kind)).toEqual(['end', 'taf', 'start', 'estimate']);
    expect(changes[1]).toMatchObject({ group: { prob: 30, kind: 'PROB' } });
    r.old.push('TAF');
    expect(upcoming([r], now, 3).map(c => c.kind)).toEqual(['end']);
  });
});

describe('airport notification priority', () => {
  it.each(['CYYT', 'CYHZ', 'CYOW', 'CYWG', 'CYEG', 'cyow'])('keeps %s issues without raising a critical flag', icao => {
    const attention: AirportView['attention'] = [{ code: 'LIFR', level: 'crit' }, { code: 'CLSD', level: 'warn' }];
    const summary = row({ icao, attention });
    expect(summary.critical).toBe(false);
    expect(summary.issues).toEqual(attention);
  });
  it.each(['CYUL', 'CYYZ', 'CYVR', 'CYYC', 'CYQM', 'CYLW'])('retains %s priority', icao => {
    expect(row({ icao, attention: [{ code: 'LIFR', level: 'crit' }] }).critical).toBe(true);
  });
});
