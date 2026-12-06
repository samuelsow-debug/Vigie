// FAA AADC normalisation and demand/capacity analysis. The sample follows the live response verified on
// 2026-11-30 ~0325Z for CYYZ (keys, STATUS/CENTER/FIX counts, 15-min buckets, 16 hourly rates, DDHHMM update).
import { describe, expect, it } from 'vitest';
import { analyse, parseAadc, periods } from '../shared/aadc';

const bucket = (day: string, time: string, st: Record<string, number>, fix: Record<string, number> = {}, center: Record<string, number> = {}, flights: unknown[] = []) => ({
  day, time,
  counts: [
    ...['Past Dept Time', 'Departing', 'EDCT Issued', 'Irregular', 'Flight Active', 'Arrived'].map(name => ({ type: 'STATUS', name, count: st[name] ?? 0 })),
    ...Object.entries(center).map(([name, count]) => ({ type: 'CENTER', name, count })),
    ...Object.entries(fix).map(([name, count]) => ({ type: 'FIX', name, count })),
  ],
  flights,
});

// 0200Z–0545Z, 15-min buckets; AAR 48 except 0400Z hour at 40 (reduced rate). Hourly totals: 38, 48, 47, 20.
const SAMPLE = {
  name: 'CYYZ', totalFlightCount: '631', cancelledFlightCount: 10, dateTime: '300324', month: '11', day: '30', year: '2026',
  defaultAarRate: '48', control: 'No GDP', rates: ['48', '48', '40', '48'], fixes: ['BOXUM', 'IMEBA', 'OTHER'],
  timeBuckets: [
    bucket('30', '0200', { Arrived: 11 }, { IMEBA: 9, BOXUM: 2 }, { ZNY: 3, OTHER: 8 }, [{ acid: 'JZA776', type: 'CRJ9', origin: 'DTW', etd: 'A30/0128', destination: 'CYYZ', eta: 'A30/0202', ete: '0', departureCenter: 'ZOB', majorAirline: 'ACA' }]),
    bucket('30', '0215', { Arrived: 10 }), bucket('30', '0230', { Arrived: 9 }), bucket('30', '0245', { Arrived: 8 }),
    bucket('30', '0300', { Arrived: 6, 'Flight Active': 6 }), bucket('30', '0315', { 'Flight Active': 12 }), bucket('30', '0330', { 'Flight Active': 10, Departing: 2 }), bucket('30', '0345', { 'Flight Active': 8, Departing: 4 }),
    bucket('30', '0400', { 'Flight Active': 6, Departing: 6, 'EDCT Issued': 2 }, { BOXUM: 10, IMEBA: 4 }), bucket('30', '0415', { Departing: 10, 'Past Dept Time': 1 }, { BOXUM: 8, IMEBA: 3 }),
    bucket('30', '0430', { Departing: 12 }, { IMEBA: 12 }), bucket('30', '0445', { Departing: 9, Irregular: 1 }, { IMEBA: 10 }),
    bucket('30', '0500', { Departing: 8 }), bucket('30', '0515', { Departing: 6 }), bucket('30', '0530', { Departing: 4 }), bucket('30', '0545', { Departing: 2 }),
  ],
};

describe('FAA AADC parsing', () => {
  const d = parseAadc(SAMPLE);
  it('reads identity, update time (DDHHMM, UTC), control and AAR', () => {
    expect(d.icao).toBe('CYYZ');
    expect(d.updated).toBe('2026-11-30T03:24:00.000Z');
    expect(d.control).toBe('No GDP');
    expect(d.defaultAar).toBe(48);
    expect(d.totalFlights).toBe(631);
    expect(d.cancelled).toBe(10);
  });
  it('turns 15-minute buckets into UTC times and maps statuses', () => {
    expect(d.buckets).toHaveLength(16);
    expect(d.buckets[0].start).toBe('2026-11-30T02:00:00.000Z');
    // FSM Status-tab mapping: Departing → Departing (No CTD), Past Dept Time → Departing (Past EDT), EDCT Issued → Departing (EDCT Issued)
    expect(d.buckets[8].status).toEqual({ arrived: 0, active: 6, edct: 2, pastDept: 0, departing: 6, irregular: 0 });
    expect(d.buckets[9].status).toMatchObject({ departing: 10, pastDept: 1 });
    expect(d.buckets[11].status.irregular).toBe(1);
    expect(d.buckets[0].flights[0]).toMatchObject({ acid: 'JZA776', origin: 'DTW', etaIso: '2026-11-30T02:02:00.000Z' });
  });
  it('aligns hourly rates on the first bucket hour', () => {
    expect(d.rates.map(r => [r.start.slice(11, 16), r.aar])).toEqual([['02:00', 48], ['03:00', 48], ['04:00', 40], ['05:00', 48]]);
  });
  it('handles a window that crosses into the next month', () => {
    const x = parseAadc({ ...SAMPLE, day: '30', month: '11', dateTime: '302324', timeBuckets: [bucket('30', '2345', { Departing: 3 }), bucket('01', '0000', { Departing: 4 })] });
    expect(x.buckets.map(b => b.start)).toEqual(['2026-11-30T23:45:00.000Z', '2026-12-01T00:00:00.000Z']);
    const y = parseAadc({ ...SAMPLE, year: '2026', month: '12', day: '31', dateTime: '312324', timeBuckets: [bucket('01', '0015', { Departing: 1 })] });
    expect(y.buckets[0].start).toBe('2027-01-01T00:15:00.000Z');
  });
  it('rejects a response without time buckets', () => {
    expect(() => parseAadc({ name: 'CYYZ' })).toThrow(/timeBuckets/);
  });
});

describe('Demand vs capacity analysis', () => {
  const d = parseAadc(SAMPLE);
  it('hourly periods sum the four buckets; 15-min capacity is AAR/4', () => {
    const h = periods(d, 60);
    expect(h.map(p => p.total)).toEqual([38, 48, 47, 20]);
    expect(h.map(p => p.cap)).toEqual([48, 48, 40, 48]);
    expect(h.map(p => p.over)).toEqual([0, 0, 7, 0]);
    const q = periods(d, 15);
    expect(q).toHaveLength(16);
    expect(q[8].cap).toBe(10);
    const half = periods(d, 30);
    expect(half).toHaveLength(8);
    expect(half[4]).toMatchObject({ total: 25, cap: 20 });
    expect(h[2].fix).toEqual({ BOXUM: 18, IMEBA: 29 }); // fixes are carried per period for the AFIX tab
  });
  it('finds the peak, hours over AAR, excess and a simple queue', () => {
    const a = analyse(d, Date.parse('2026-11-30T03:00:00Z'), Date.parse('2026-11-30T06:00:00Z'));
    expect(a.hours).toBe(3);
    expect(a.demand).toBe(115);
    expect(a.capacity).toBe(136);
    expect(a.peak?.start).toBe('2026-11-30T03:00:00.000Z'); // highest demand (48) — the 04Z hour (47) is the one over its reduced AAR
    expect(a.overHours.map(p => p.start.slice(11, 13))).toEqual(['04']);
    expect(a.excess).toBe(7);
    expect(a.queue.max).toBe(7);
    expect(a.queue.endsWith).toBe(0); // the 05Z hour (20 vs 48) absorbs the queue
    expect(a.queue.clearMin).toBe(Math.round(7 / 40 * 60));
  });
  it('a period typed to the minute is counted on the 15-minute buckets it covers; hourly figures keep whole hours', () => {
    const q = periods(d, 15);
    const T = (hhmm: string) => Date.parse(`2026-11-30T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);
    const inQ = (a: string, b: string) => q.filter(p => Date.parse(p.start) >= T(a) && Date.parse(p.start) < T(b));
    const a = analyse(d, T('0330'), T('0510')); // 0510 rounds up to 0515
    expect(a.from).toBe('2026-11-30T03:30:00.000Z');
    expect(a.to).toBe('2026-11-30T05:15:00.000Z');
    expect(a.hours).toBe(1.75);
    expect(a.demand).toBe(inQ('0330', '0515').reduce((x, p) => x + p.total, 0));
    expect(a.capacity).toBe(inQ('0330', '0515').reduce((x, p) => x + (p.cap ?? 0), 0));
    expect(a.overHours.map(p => p.start.slice(11, 13))).toEqual(['04']); // the whole hours touched: 03, 04, 05
    const whole = analyse(d, T('0400'), T('0500'));
    expect(whole.hours).toBe(1); // whole hours: unchanged
  });
  it('reports how firm the demand is and the main flows', () => {
    const a = analyse(d, Date.parse('2026-11-30T04:00:00Z'), Date.parse('2026-11-30T05:00:00Z'));
    expect(a.firm.airborneOrLanded).toBe(6);
    expect(a.firm.notDeparted).toBe(38);
    expect(a.firm.edct).toBe(2);
    expect(a.firm.pastDept).toBe(1);
    expect(a.firm.irregular).toBe(1);
    expect(a.fixes[0]).toMatchObject({ name: 'IMEBA', n: 29 });
  });
  it('a user-entered AAR replaces the FAA rate everywhere', () => {
    const a = analyse(d, Date.parse('2026-11-30T03:00:00Z'), Date.parse('2026-11-30T06:00:00Z'), 60);
    expect(a.capacity).toBe(180);
    expect(a.overHours).toHaveLength(0);
  });
});
