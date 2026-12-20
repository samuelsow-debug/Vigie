import { describe, expect, it } from 'vitest';
import {
  cptPlanWindows, emptyReviewedOperationalInputs, isReviewedOperationalInputs,
  parseReviewedOperationalInputs, type OperationalInputsDraft, type ReviewedOperationalInputs,
} from '../shared/briefingInputs';
import { fields, type Row } from '../shared/cptFields';

const now = Date.parse('2026-12-23T12:45:00Z');
const period = (changes: Record<string, unknown> = {}) => ({
  id: 'yyz-tower-am', icao: 'CYYZ', unit: 'tower',
  from: '2026-12-23T05:00:00-05:00', to: '2026-12-23T18:00:00-05:00',
  available: null, required: null, status: 'unknown', aarLimit: null,
  notes: '', source: 'Staffing summary.png', ...changes,
});
const cptRow = (changes: Partial<Row> = {}): Row => ({
  ...Object.fromEntries(fields.map(k => [k, ''])), plan: 'Morning', mode: 'Parallel',
  fromZ: '1000', untilZ: '1400', aar: '42', dep: '36', arrRwy: '06L/05', depRwy: '06R', ...changes,
} as Row);
const plan = (changes: Record<string, unknown> = {}) => ({
  id: 'yyz-cpt-am', icao: 'CYYZ', dateUTC: '2026-12-23', rows: [cptRow()], source: 'CPT.png', ...changes,
});
const input = (staffing: unknown[] = [period()], cpt: unknown[] = []) => ({ version: 1, staffing, cpt });

describe('reviewed staffing inputs', () => {
  it('represents tower and terminal separately for all four hubs, keeping unknowns and zero distinct', () => {
    const staffing = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'].flatMap(icao => ['tower', 'terminal'].map(unit =>
      period({ id: `${icao}-${unit}`, icao, unit, available: 0, required: 6, aarLimit: null })));
    const saved = parseReviewedOperationalInputs(input(staffing), now);
    expect(saved.staffing).toHaveLength(8);
    expect(saved.staffing.every(r => r.available === 0 && r.required === 6 && r.aarLimit === null && r.status === 'unknown')).toBe(true);
    expect(saved.staffing[0]).toMatchObject({ from: '2026-12-23T10:00:00.000Z', to: '2026-12-23T23:00:00.000Z', reviewedAt: now });
    expect(parseReviewedOperationalInputs(input([period({ aarLimit: 0 })]), now).staffing[0].aarLimit).toBe(0);
  });

  it('does not calculate a staffing status or capacity from the reviewed counts', () => {
    const row = parseReviewedOperationalInputs(input([period({ available: 2, required: 8 })]), now).staffing[0];
    expect(row.status).toBe('unknown');
    expect(row.aarLimit).toBeNull();
    expect(parseReviewedOperationalInputs(input([period({ available: null, required: 8, status: 'limited', aarLimit: 24 })]), now)
      .staffing[0]).toMatchObject({ available: null, status: 'limited', aarLimit: 24 });
  });

  it.each([-1, 0.5, 501, Number.NaN, '4', undefined])('rejects invalid aggregate counts and AAR limits: %s', bad => {
    for (const key of ['available', 'required', 'aarLimit']) {
      expect(() => parseReviewedOperationalInputs(input([period({ [key]: bad })]), now)).toThrow(/0–500/);
    }
  });

  it.each([
    ['2026-12-23T05:00', '2026-12-23T18:00Z'],
    ['2026-02-30T05:00Z', '2026-03-01T18:00Z'],
    ['2026-12-23T24:00Z', '2026-12-24T18:00Z'],
    ['2026-12-23T18:00Z', '2026-12-23T18:00Z'],
    ['2026-12-23T18:00Z', '2026-12-23T05:00Z'],
    ['2026-12-23T05:00Z', '2027-01-01T18:00Z'],
  ])('requires an explicit, valid and bounded effective period: %s – %s', (from, to) => {
    expect(() => parseReviewedOperationalInputs(input([period({ from, to })]), now)).toThrow();
  });

  it('rejects overlapping records for the same unit but allows gaps, adjacency and separate units', () => {
    const morning = period({ to: '2026-12-23T14:00Z' });
    expect(() => parseReviewedOperationalInputs(input([morning,
      period({ id: 'overlap', from: '2026-12-23T13:59Z' })]), now)).toThrow(/overlap/);
    const saved = parseReviewedOperationalInputs(input([morning,
      period({ id: 'afternoon', from: '2026-12-23T14:00Z' }),
      period({ id: 'terminal', unit: 'terminal' }),
      period({ id: 'other-hub', icao: 'CYVR' })]), now);
    expect(saved.staffing).toHaveLength(4);
  });

  it('server-stamps an explicit save, ignores supplied reviews and strips image/person fields', () => {
    const saved = parseReviewedOperationalInputs({ ...input([period({ reviewedAt: now + 1_000_000,
      image: 'data:image/png;base64,private', employees: ['Private employee'] })]), reviewed: true }, now);
    expect(saved.staffing[0].reviewedAt).toBe(now);
    expect(JSON.stringify(saved)).not.toMatch(/private|employee|image|reviewed"/i);
    expect(isReviewedOperationalInputs(saved, now)).toBe(true);
  });

  it('keeps the review age of unchanged rows and updates only changed content', () => {
    const previous = parseReviewedOperationalInputs(input([period(), period({ id: 'terminal', unit: 'terminal' })], [plan()]), now);
    const later = now + 60 * 60_000;
    const unchanged = parseReviewedOperationalInputs(previous, later, previous);
    expect(unchanged).toEqual(previous);
    const draft = structuredClone(previous);
    draft.staffing[1].available = 5;
    draft.staffing[0].reviewedAt = later;
    draft.cpt[0].reviewedAt = later;
    const changed = parseReviewedOperationalInputs(draft, later, previous);
    expect(changed.staffing.map(r => r.reviewedAt)).toEqual([now, later]);
    expect(changed.cpt[0].reviewedAt).toBe(now);
    const newPlan = parseReviewedOperationalInputs(input([], [plan({ rows: [cptRow({ aar: '30' })] })]), later, previous);
    expect(newPlan.cpt[0].reviewedAt).toBe(later);
  });

  it('requires review timestamps on stored data and does not renew them when reading', () => {
    expect(isReviewedOperationalInputs(input(), now)).toBe(false);
    const saved = parseReviewedOperationalInputs(input([], [plan()]), now);
    expect(isReviewedOperationalInputs(saved, now)).toBe(true);
    expect(isReviewedOperationalInputs(saved, now - 1)).toBe(false);
    expect(saved.cpt[0].reviewedAt).toBe(now);
    const broken = { ...saved, cpt: [{ ...saved.cpt[0], reviewedAt: 0 }] };
    expect(isReviewedOperationalInputs(broken, now)).toBe(false);
    expect(() => parseReviewedOperationalInputs(saved, now + 1, broken as ReviewedOperationalInputs)).toThrow(/Previously/);
  });

  it('rejects noncanonical stored values so the guard cannot claim a blank count is numeric', () => {
    const saved = parseReviewedOperationalInputs(input(), now);
    expect(isReviewedOperationalInputs({ ...saved, staffing: [{ ...saved.staffing[0], available: '' }] }, now)).toBe(false);
    expect(isReviewedOperationalInputs({ ...saved, staffing: [{ ...saved.staffing[0], from: '2026-12-23T05:00-05:00' }] }, now)).toBe(false);
  });

  it('requires source labels, bounded records and distinct input identities', () => {
    for (const source of ['', '/private/staff.png', 'C:\\Users\\private\\staff.png', 'https://example.test/staff.png', 'data:image/png;base64,abc']) {
      expect(() => parseReviewedOperationalInputs(input([period({ source })]), now)).toThrow();
    }
    expect(() => parseReviewedOperationalInputs(input([period({ icao: 'CYOW' })]), now)).toThrow();
    expect(() => parseReviewedOperationalInputs(input([period({ unit: 'ACC' })]), now)).toThrow();
    expect(() => parseReviewedOperationalInputs(input([period()], [plan({ id: 'yyz-tower-am' })]), now)).toThrow(/distinct/);
    expect(() => parseReviewedOperationalInputs(input(Array.from({ length: 65 }, (_, i) => period({ id: 'row-' + i }))), now)).toThrow();
  });

  it('starts and clears safely with no reviewed operational inputs', () => {
    const empty = emptyReviewedOperationalInputs();
    expect(empty).toEqual({ version: 1, staffing: [], cpt: [] });
    expect(isReviewedOperationalInputs(empty, now)).toBe(true);
    const prior = parseReviewedOperationalInputs(input(), now);
    expect(parseReviewedOperationalInputs(empty, now + 1, prior)).toEqual(empty);
    expect(emptyReviewedOperationalInputs()).not.toBe(empty);
  });
});

describe('reviewed YYZ CPT inputs', () => {
  it('keeps AAR and DEP separate, preserves an explicit zero and optional blanks, and retains gaps', () => {
    const rows = [cptRow({ aar: '0', fromZ: '1000', untilZ: '1200' }), cptRow({ plan: 'Later', fromZ: '1300', untilZ: '2400', aar: '42.5' })];
    const saved = parseReviewedOperationalInputs(input([], [plan({ rows })]), now).cpt[0];
    expect(saved.rows).toEqual(rows);
    const windows = cptPlanWindows(saved);
    expect(windows.map(w => [new Date(w.from).toISOString(), new Date(w.to).toISOString()])).toEqual([
      ['2026-12-23T10:00:00.000Z', '2026-12-23T12:00:00.000Z'],
      ['2026-12-23T13:00:00.000Z', '2026-12-24T00:00:00.000Z'],
    ]);
    expect(windows[0].row.aar).toBe('0');
    expect(windows[0].row.dep).toBe('36');
  });

  it('requires a single valid UTC day, an explicit YYZ plan and reviewed separate rates', () => {
    for (const change of [
      { icao: 'CYVR' }, { dateUTC: '2026-02-30' }, { dateUTC: '2026-12-23T00:00Z' }, { rows: [] },
      { rows: [cptRow({ aar: '' })] }, { rows: [cptRow({ dep: '' })] },
      { rows: [cptRow({ fromZ: '2300', untilZ: '0200' })] }, { rows: [cptRow({ aar: '501' })] },
      { rows: [cptRow({ mode: '' })] }, { rows: [cptRow({ arrRwy: '99L' })] },
    ]) expect(() => parseReviewedOperationalInputs(input([], [plan(change)]), now)).toThrow();
  });

  it('rejects overlapping alternative plans and permits adjacent periods on consecutive days', () => {
    expect(() => parseReviewedOperationalInputs(input([], [plan(), plan({ id: 'alternative' })]), now)).toThrow(/overlap/);
    expect(() => parseReviewedOperationalInputs(input([], [plan({ rows: [cptRow(), cptRow({ fromZ: '1300', untilZ: '1600' })] })]), now)).toThrow(/overlap/);
    const saved = parseReviewedOperationalInputs(input([], [
      plan({ rows: [cptRow({ fromZ: '1000', untilZ: '2400' })] }),
      plan({ id: 'tomorrow', dateUTC: '2026-12-24', rows: [cptRow({ fromZ: '0000', untilZ: '1200' })] }),
    ]), now);
    expect(saved.cpt).toHaveLength(2);
  });

  it('does not allow imported review claims or extra image data into the saved CPT contract', () => {
    const draft: OperationalInputsDraft = { version: 1, staffing: [], cpt: [plan() as OperationalInputsDraft['cpt'][number]] };
    const saved = parseReviewedOperationalInputs({ ...draft, cpt: [{ ...draft.cpt[0], reviewedAt: now + 99, image: 'private',
      rows: [{ ...cptRow(), reviewed: true, employee: 'private' }] }] }, now);
    expect(saved.cpt[0].reviewedAt).toBe(now);
    expect(Object.keys(saved.cpt[0].rows[0])).toEqual([...fields]);
    expect(JSON.stringify(saved)).not.toContain('private');
  });
});
