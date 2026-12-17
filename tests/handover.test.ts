import { describe, expect, it } from 'vitest';
import { DAY, append, emptyJournal, observe, reading, sinceUtc, type ChangeRecord } from '../src/handover';
import type { Summary } from '../src/overview';

const now = Date.parse('2026-12-17T00:15:00Z');
const hour = '2026-12-17T00:00:00Z';
const first = { wx: 'VFR', observed: now - 60_000, rate: 42, excess: { [hour]: 0 } };
const base = observe(emptyJournal(), { CYUL: first }, now);

describe('Shift handover', () => {
  it('builds a quiet baseline and avoids writing identical readings', () => {
    expect(base.start).toBe(now);
    expect(base.entries).toEqual([]);
    expect(observe(base, { CYUL: first }, now + 1)).toBe(base);
  });

  it('reports category, AAR and threshold changes for matching hours only', () => {
    const next = { wx: 'IFR', observed: now, rate: 35, excess: { [hour]: 4, later: 7 } };
    const j = observe(base, { CYUL: next }, now + 2000);
    expect(j.entries.map(e => e.kind)).toEqual(['wx', 'rate', 'over']);
    expect(j.entries[2]).toMatchObject({ from: '0', to: '+4', hour });
    const higher = observe(j, { CYUL: { ...next, excess: { [hour]: 8 } } }, now + 3000);
    expect(higher.entries).toEqual(j.entries);
    const cleared = observe(higher, { CYUL: { excess: { [hour]: 0 } } }, now + 4000);
    expect(cleared.entries.at(-1)).toMatchObject({ kind: 'within', from: '+8', to: '0' });
  });

  it('does not mistake a failed feed, older fallback, new station or roll-over for a change', () => {
    const failed = observe(base, { CYUL: {} }, now + 1);
    expect(failed.last.CYUL).toEqual(first);
    const old = observe(failed, { CYUL: { wx: 'IFR', observed: now - 120_000, excess: { later: 1 } }, CYYZ: first }, now + 2);
    expect(old.entries).toEqual([]);
    expect(old.last.CYUL.wx).toBe('VFR');
    const resumed = observe(old, { CYUL: { wx: 'IFR', observed: now } }, now + 3);
    expect(resumed.entries).toHaveLength(1);
    expect(resumed.last.CYYZ).toBeUndefined();
  });

  it('skips partial and stale data, while an explicit user rate remains available', () => {
    const sample = { v: { metar: { time: hour, cat: { cat: 'MVFR', partial: true } } },
      old: [], d: { hour: Date.parse(hour), rate: 32, stale: true, rows: [{ start: hour, cap: 32, over: 3 }] } } as unknown as Summary;
    expect(reading(sample)).toEqual({});
    expect(reading({ ...sample, d: { ...sample.d, manual: true } })).toEqual({ rate: 32 });
    sample.v.metar!.cat.partial = false;
    expect(reading({ ...sample, old: ['METAR'] })).toEqual({});
    expect(reading({ ...sample, d: { ...sample.d, stale: false } })).toMatchObject({ wx: 'MVFR', rate: 32, excess: { [hour]: 3 } });
  });

  it('limits the forward window to six hours and avoids gaps in capacity', () => {
    const six = new Date(Date.parse(hour) + 6 * 3600000).toISOString();
    const sample = { v: {}, old: [], d: { hour: Date.parse(hour), rows: [
      { start: hour, cap: null, over: 1 }, { start: six, cap: 28, over: 2 },
    ] } } as unknown as Summary;
    expect(reading(sample)).toEqual({});
  });

  it('interprets time in UTC across midnight without accepting incomplete input', () => {
    expect(sinceUtc(now, '23:45')).toBe(now - 30 * 60_000);
    expect(sinceUtc(now, '00:15')).toBe(now);
    for (const s of ['', '00:60', '24:00', '12:0', '12:00Z']) expect(sinceUtc(now, s)).toBeNull();
  });

  it('expires old entries and reports the first retained time if the limit was reached', () => {
    const entries = Array.from({ length: 805 }, (_, i): ChangeRecord => ({
      icao: 'CYVR', kind: 'rate', from: '42', to: '41', at: new Date(now - 1000 + i).toISOString(),
    }));
    const j = append(base, entries, now);
    expect(j.entries).toHaveLength(800);
    expect(j.start).toBe(now - 995);
    expect(observe(j, { CYUL: first }, now + DAY).entries).toEqual([]);
  });
});
