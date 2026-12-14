import { describe, expect, it } from 'vitest';
import { ADM_TEXT } from '../shared/admDraw';
import { diagramAt, inspectionBounds, inspectionCursor } from '../shared/admTimeline';
import type { AdmData } from '../shared/aerodrome';
import type { Notam } from '../shared/types';

const T = Date.parse('2026-12-14T12:00:00Z'), H = 3600_000, M = 60_000;
const map: AdmData = { icao: 'TEST', fetchedAt: '', source: 'synthetic', ways: [
  { k: 'rwy', ref: '09/27', c: [-75, 45, -74.97, 45] },
  { k: 'twy', ref: 'A', c: [-75, 45.002, -74.97, 45.002] },
] };
const n = (id: string, text: string, category: string, intervals: Array<[number, number | null]>, scheduleParsed = true): Notam =>
  ({ id, text, category, scheduleParsed, errors: [], intervals: intervals.map(([s, e]) => ({ start: new Date(s).toISOString(), end: e == null ? null : new Date(e).toISOString() })) } as Notam);

describe('NOTAM diagram time inspection', () => {
  it('keeps runway labels unchanged and shrinks taxiway signs and collision bounds', () => {
    expect(ADM_TEXT.rwy.font).toBe(12);
    expect(ADM_TEXT.twy.font).toBe(8);
    expect(ADM_TEXT.twy.h).toBe(11);
  });
  it('shows only closures active at the cursor, with exact start/end boundaries', () => {
    const a = n('A', 'TWY A CLSD', 'TWY', [[T + H, T + 2*H], [T + 3*H, T + 4*H]]);
    const b = n('B', 'RWY 09/27 CLSD', 'RWY_CLOSURE', [[T + 2*H, null]]);
    const at = (t: number) => diagramAt(map, [a, b], t).mapped.map(c => c.notam);
    expect(at(T)).toEqual([]);
    expect(at(T + H)).toEqual(['A']);
    expect(at(T + 2*H)).toEqual(['B']);
    expect(at(T + 3*H)).toEqual(['A', 'B']);
    expect(at(T + 4*H)).toEqual(['B']);
  });
  it('does not paint a missing taxiway, unresolved partial closure or unparsed schedule as confirmed', () => {
    const notices = [
      n('A', 'TWY A BTN TWY X AND TWY Y CLSD', 'TWY', [[T, null]]),
      n('B', 'TWY X CLSD', 'TWY', [[T, null]]),
      n('C', 'RWY 09/27 CLSD', 'RWY_CLOSURE', [[T, null]], false),
      n('D', 'TWY A WIP', 'TWY', [[T, null]]),
    ];
    const result = diagramAt(map, notices, T);
    expect(result.mapped).toEqual([]);
    expect(result.other.map(x => x.id)).toEqual(['A', 'B', 'C', 'D']);
  });
  it('keeps conditional restrictions distinct from full closures', () => {
    const x = n('A', 'TWY A CLSD TO ACFT WINGSPAN MORE THAN 118FT', 'TWY', [[T, null]]);
    expect(diagramAt(map, [x], T).mapped[0].state).toBe('restricted');
  });
  it('uses minute bounds and keeps inspection within the visible future range', () => {
    expect(inspectionBounds(T-H, 2, T+1)).toEqual({ min: T+M, max: T+H });
    expect(inspectionCursor(T+H, T+2*H, 2, T)).toBe(T+2*H);
    expect(inspectionCursor(T+3*H, T, 2, T)).toBe(T+2*H);
    expect(inspectionCursor(T-1, T, 2, T)).toBeNull();
    expect(inspectionCursor(T+H, T-3*H, 1, T)).toBeNull();
    expect(inspectionCursor(null, T, 2, T)).toBeNull();
  });
});
