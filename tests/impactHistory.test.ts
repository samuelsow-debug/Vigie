import { describe, it, expect } from 'vitest';
import {
  changes, currentPoint, restorePoint, snapshot, type BaselineRow,
} from '../src/shift/impactHistory';
import { HOUR } from '../src/overview';
import type { L } from '../src/shift/model';

const en: L = a => a;
const fr: L = (_, b) => b;
const call = Date.parse('2026-12-18T12:45:00Z');
const q = HOUR / 4;
function row(start = call, n = 4): BaselineRow {
  return { id: 'CYYZ', config: 'ARR 24L · DEP 23', slots: Array.from({length: n}, (_, i) =>
    ({ at: start + i * q, demand: 10, fsm: 40, main: 'VFR', conditional: '' })) };
}

describe('Webinar snapshots', () => {
  it('uses Toronto planning times in both seasons and retains the actual capture timestamp', () => {
    for (const [day, times] of [
      ['2026-12-18', ['12:45', '15:45', '20:00', '22:45']],
      ['2026-07-18', ['11:45', '14:45', '19:00', '21:45']],
    ] as const) {
      for (const time of times) {
        const at = Date.parse(day + 'T' + time + 'Z');
        const point = snapshot([row(at)], at + 14_000)!;
        expect(point.call).toBe(at);
        expect(point.at).toBe(at + 14_000);
        expect(snapshot([row(at)], at - 1)).toBeNull();
        expect(snapshot([row(at)], at + 60_000)).toBeNull();
      }
    }
  });
  it('does not label a prior automatic point as the last call after a missed webinar', () => {
    const point = snapshot([row()], call);
    expect(currentPoint(point, call + 3 * HOUR - 1)).toEqual(point);
    expect(currentPoint(point, call + 3 * HOUR)).toBeNull();
    expect(currentPoint(point, call - 1)).toBeNull();
    const manual = snapshot([row()], call + 10_000, true)!;
    expect(manual.call).toBeNull();
    expect(currentPoint(manual, call + 11 * HOUR)).toEqual(manual);
    expect(currentPoint(manual, manual.at + 12 * HOUR)).toBeNull();
  });
  it('stores a bounded independent copy of eligible fields only and validates reloads', () => {
    const draft = { ...row(call - q, 60), text: 'private draft', token: 'secret' };
    const rows = [{ ...draft, slots: draft.slots.map(s => ({ ...s, cpt: 99, plan: 'private plan' })) },
      { ...draft, id: 'CYHZ' }];
    const point = snapshot(rows, call)!;
    rows[0].slots[1].demand = 44;
    expect(point.rows).toHaveLength(1);
    expect(point.rows[0].slots).toHaveLength(48);
    expect(point.rows[0].slots[0]).toMatchObject({ at: call, demand: 10 });
    const raw = JSON.stringify(point);
    expect(raw).not.toMatch(/private|token|secret|cpt|CYHZ/);
    expect(restorePoint(raw, call + HOUR)).toEqual(point);
    expect(restorePoint(raw, call + 3 * HOUR)).toBeNull();
    for (const bad of ['', '{', 'null', '{"at":0}', JSON.stringify({ ...point, call: call + HOUR })]) {
      expect(restorePoint(bad, call)).toBeNull();
    }
  });
  it('avoids empty snapshots and keeps real zeros', () => {
    const empty = { ...row(), config: '', slots: [{at: call, demand: null, fsm: null, main: '', conditional: ''}] };
    expect(snapshot([empty], call)).toBeNull();
    const closed = { ...empty, slots: [{ ...empty.slots[0], demand: 0, fsm: 0 }] };
    expect(snapshot([closed], call)?.rows).toEqual([closed]);
    expect(snapshot([{ ...closed, slots: [...closed.slots, ...closed.slots] }], call)).toBeNull();
  });
});

describe('Changes in the same UTC quarters', () => {
  it('compares only overlapping actual times and reports the largest change and count', () => {
    const prev = row();
    const now = row(call + q);
    now.config = 'ARR 05 · DEP 06R';
    now.slots[0].demand = 13;
    now.slots[1].demand = 0;
    now.slots[1].fsm = 32;
    now.slots[2].fsm = 0;
    now.slots[3].demand = 80;
    now.slots.reverse();
    expect(changes(prev, now, call + q, call + 4 * q, en)).toEqual([
      'RWY · ARR 24L · DEP 23 → ARR 05 · DEP 06R',
      'Demand · 1315Z · 10 → 0 · 2 intervals',
      'AAR FSM · 1330Z · 40 → 0 · 2 intervals',
    ]);
    expect(changes(prev, { ...now, config: prev.config }, call + q, call + 2 * q, fr)).toEqual(['Demande · 1300Z · 10 → 13']);
  });
  it('never aligns equal clock times on different days or suggests a change for missing data', () => {
    const wrongDay = row(call + 24 * HOUR);
    wrongDay.slots[0].demand = 24;
    expect(changes(wrongDay, row(), call, call + HOUR, en)).toEqual([
      'Comparison unavailable · Demand, AAR FSM, TAF',
    ]);
    expect(changes(undefined, row(), call, call + HOUR, fr)).toEqual(['Comparaison indisponible']);
    const sparse = row();
    sparse.config = '';
    sparse.slots[0] = { ...sparse.slots[0], demand: null, fsm: null, main: '', conditional: '' };
    const prior = row();
    prior.slots[0].conditional = 'TEMPO -SN';
    expect(changes(prior, sparse, call, call + HOUR, fr)).toEqual(['Comparaison indisponible · RWY', 'Couverture partielle']);
    expect(changes(row(), row(), call, call + HOUR, en)).toEqual([]);
  });
  it('keeps date context at UTC midnight', () => {
    const start = Date.parse('2026-12-18T23:45Z');
    const next = row(start);
    next.slots[1].fsm = 25;
    expect(changes(row(start), next, start, start + HOUR, en)[0]).toContain('12-19 0000Z');
  });
  it('drops ambiguous duplicate quarters and never interprets a broken overlay as none', () => {
    const previous = row();
    previous.slots[0].conditional = 'TEMPO 1245Z–1300Z SN';
    const malformed = row();
    malformed.slots[0].conditional = 'X'.repeat(513);
    malformed.slots.push({ ...malformed.slots[1], demand: 30 });
    const saved = snapshot([malformed], call)!;
    expect(changes(saved.rows[0], previous, call, call + HOUR, en)).toEqual(['Partial coverage']);
  });
  it('distinguishes shifted prevailing conditions from conditional windows', () => {
    const before = row(), after = row();
    for (const s of before.slots.slice(1)) s.main = 'IFR -SN';
    for (const s of after.slots.slice(2)) s.main = 'IFR -SN';
    before.slots[1].conditional = 'TEMPO 1300Z–1315Z +SN';
    after.slots[2].conditional = 'TEMPO 1315Z–1330Z +SN';
    expect(changes(before, after, call, call + HOUR, en)).toEqual([
      'TAF · IFR -SN · 1300Z → 1315Z',
      'TAF conditional · TEMPO +SN · 1300Z–1315Z → 1315Z–1330Z',
    ]);
  });
  it('respects minute-specific FM changes and a genuinely removed overlay', () => {
    const before = row(), after = row();
    before.slots[1].main = 'VFR → FM 1305Z IFR -SN';
    after.slots[1].main = 'VFR → FM 1310Z IFR -SN';
    before.slots[1].conditional = 'PROB30 TS';
    expect(changes(before, after, call, call + HOUR, fr)).toEqual([
      'TAF · FM IFR -SN · 1305Z → 1310Z',
      'TAF conditionnel · 1300Z · PROB30 TS → aucun',
    ]);
  });
});
