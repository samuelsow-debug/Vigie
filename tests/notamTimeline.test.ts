import { describe, expect, it } from 'vitest';
import {
  canvasBounds, clampSpan, clampStart, clock, fromLocalInput, inRange, liveIntervals, presetStart, relClock, relDays, relSuffix,
  spanHours, tickStep, toLocalInput, zonedToUtc,
} from '../shared/notamTimeline';
import type { Notam } from '../shared/types';

const H = 3600_000;
const now = Date.parse('2026-12-01T02:54:00Z');
const mk = (intervals: Array<[string, string | null]>): Notam => ({
  id: 'X1/26', kind: 'N', fir: 'CZUL', qcode: 'MRLC', scope: 'A', locations: ['CYUL'], start: intervals[0][0], end: intervals[intervals.length - 1][1], endEst: false, perm: false,
  schedule: null, scheduleParsed: true, intervals: intervals.map(([start, end]) => ({ start, end })), text: 'RWY 06R/24L CLSD.', textFr: null, lower: null, upper: null, raw: '',
  category: 'RWY_CLOSURE', subjects: ['RWY 06R/24L'], relation: 'AD', queriedFor: 'CYUL', issued: null, source: 'test', errors: [],
});

describe('ranges', () => {
  it('spans per preset, custom clamped to 2 h – 14 days', () => {
    expect(spanHours('tt', 0)).toBe(48);
    expect(spanHours('6h', 0)).toBe(6);
    expect(spanHours('12h', 0)).toBe(12);
    expect(spanHours('7d', 0)).toBe(168);
    expect(spanHours('custom', 30)).toBe(30);
    expect(spanHours('custom', 1)).toBe(2);
    expect(spanHours('custom', 9999)).toBe(336);
    expect(clampSpan(Number.NaN)).toBe(48);
  });
  it('day ranges start at midnight of the axis zone, hour ranges at the current hour', () => {
    expect(new Date(presetStart('tt', now, 'utc', 'UTC')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(new Date(presetStart('7d', now, 'utc', 'UTC')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(new Date(presetStart('6h', now, 'utc', 'UTC')).toISOString()).toBe('2026-12-01T02:00:00.000Z');
    // 02:54Z on 1 Dec is 21:54 EST on 30 Nov in Toronto
    expect(new Date(presetStart('tt', now, 'local', 'America/Toronto')).toISOString()).toBe('2026-11-30T05:00:00.000Z');
  });
  it('the canvas runs from yesterday to 15 days ahead and a view always fits inside it', () => {
    const [c0, c1] = canvasBounds(now, 'utc', 'UTC');
    expect(new Date(c0).toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(new Date(c1).toISOString()).toBe('2026-12-16T00:00:00.000Z');
    expect(clampStart(c0 - 5 * H, 48, c0, c1)).toBe(c0);
    expect(clampStart(c1, 48, c0, c1)).toBe(c1 - 48 * H);
    expect(clampStart(c0 + 10 * H, 48, c0, c1)).toBe(c0 + 10 * H);
  });
});

describe('which notices are in range', () => {
  it('hides periods that have already ended', () => {
    const n = mk([['2026-11-30T05:00:00Z', '2026-11-30T11:00:00Z'], ['2026-12-01T05:00:00Z', '2026-12-01T11:00:00Z']]);
    expect(liveIntervals(n, now)).toHaveLength(1);
    expect(inRange(n, Date.parse('2026-11-30T00:00:00Z'), Date.parse('2026-11-30T23:59:00Z'), now)).toBe(false);
    expect(inRange(n, Date.parse('2026-12-01T00:00:00Z'), Date.parse('2026-12-02T00:00:00Z'), now)).toBe(true);
  });
  it('a daily schedule outside the window is not in range; a permanent notice always is once started', () => {
    const n = mk([['2026-12-01T05:00:00Z', '2026-12-01T11:00:00Z'], ['2026-12-04T05:00:00Z', '2026-12-04T11:00:00Z']]);
    expect(inRange(n, Date.parse('2026-12-02T00:00:00Z'), Date.parse('2026-12-04T00:00:00Z'), now)).toBe(false);
    expect(inRange(n, Date.parse('2026-12-04T00:00:00Z'), Date.parse('2026-12-06T00:00:00Z'), now)).toBe(true);
    const perm = mk([['2026-11-20T00:00:00Z', null]]);
    expect(inRange(perm, Date.parse('2026-12-10T00:00:00Z'), Date.parse('2026-12-11T00:00:00Z'), now)).toBe(true);
  });
});

describe('labels', () => {
  it('clock and relative day suffix', () => {
    expect(clock(Date.parse('2026-12-04T05:00:00Z'), 'utc', 'UTC')).toBe('05:00Z');
    expect(clock(Date.parse('2026-12-04T05:00:00Z'), 'local', 'America/Toronto')).toBe('00:00');
    expect(relDays(Date.parse('2026-12-04T05:00:00Z'), now, 'utc', 'UTC')).toBe(3);
    expect(relClock(Date.parse('2026-12-04T05:00:00Z'), now, 'utc', 'UTC', 'en')).toBe('05:00Z (+3 days)');
    expect(relClock(Date.parse('2026-12-02T11:00:00Z'), now, 'utc', 'UTC', 'fr')).toBe('11:00Z (+1 jour)');
    expect(relClock(Date.parse('2026-12-01T11:00:00Z'), now, 'utc', 'UTC', 'en')).toBe('11:00Z');
    expect(relSuffix(-1, 'en')).toBe('(−1 day)');
    // local: 05:00Z on 4 Dec is midnight in Toronto on 4 Dec, four calendar days after 30 Nov (local "today")
    expect(relClock(Date.parse('2026-12-04T05:00:00Z'), now, 'local', 'America/Toronto', 'en')).toBe('00:00 (+4 days)');
  });
  it('tick step keeps labels apart', () => {
    expect(tickStep(140)).toBe(1);
    expect(tickStep(40)).toBe(2);
    expect(tickStep(19)).toBe(6);
    expect(tickStep(5)).toBe(24);
  });
});

describe('custom range inputs', () => {
  it('round-trip in UTC and in a local zone across DST', () => {
    expect(toLocalInput(Date.parse('2026-12-03T05:30:00Z'), 'utc', 'UTC')).toBe('2026-12-03T05:30');
    expect(fromLocalInput('2026-12-03T05:30', 'utc', 'UTC')).toBe(Date.parse('2026-12-03T05:30:00Z'));
    // British Columbia stays on UTC−7 year-round from November 2026 (shared/tz PERMANENT_DST_2026)
    const ms = fromLocalInput('2026-12-03T00:00', 'local', 'America/Vancouver')!;
    expect(new Date(ms).toISOString()).toBe('2026-12-03T07:00:00.000Z');
    expect(toLocalInput(ms, 'local', 'America/Vancouver')).toBe('2026-12-03T00:00');
    expect(fromLocalInput('nonsense', 'utc', 'UTC')).toBeNull();
    expect(zonedToUtc(2026, 7, 1, 12, 0, 'local', 'America/Halifax')).toBe(Date.parse('2026-07-01T15:00:00Z'));
  });
});
