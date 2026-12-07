// Demonstration fixtures (src/fixtures.ts): the NOTAMs must not change from one refresh to the next, or every
// refresh raises "changed" alerts in demonstration mode (they did until 1.55, for the NOTAMs timed from the clock).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isActiveAt, notamSignature } from '../shared/notam';
import type { Notam } from '../shared/types';
import { demoFeed } from '../src/fixtures';

const IDS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR', 'CYHZ'];
const notamsAt = async (iso: string) => {
  vi.setSystemTime(new Date(iso));
  const p = demoFeed('notam', { ids: IDS }) as Promise<{ notams: Notam[] }>;
  await vi.advanceTimersByTimeAsync(200);
  return (await p).notams;
};

describe('demonstration NOTAMs', () => {
  afterEach(() => vi.useRealTimers());
  it('are the same at any minute of the day, and those in force stay in force', async () => {
    vi.useFakeTimers();
    const a = await notamsAt('2026-12-07T10:00:20Z');
    const b = await notamsAt('2026-12-07T10:01:05Z');   // the next minute
    const c = await notamsAt('2026-12-07T22:47:55Z');   // late the same day
    // (the surface report is a rolling report: it is the same through the hour, and renewed each hour)
    const sig = (list: Notam[], rsc = false) => Object.fromEntries(list.filter(n => rsc || !/^RSC /.test(n.text)).map(n => [n.id, notamSignature(n)]));
    expect(a.length).toBeGreaterThan(10);
    expect(sig(b, true)).toEqual(sig(a, true));
    // later the same day: nothing new, nothing changed; what is gone had reached its end
    const sa = sig(a), sc = sig(c);
    for (const [id, x] of Object.entries(sc)) expect(sa[id], id).toBe(x);
    for (const n of a.filter(n => !(n.id in sc) && !/^RSC /.test(n.text))) expect(Date.parse(n.end!), n.id).toBeLessThanOrEqual(Date.parse('2026-12-07T22:47:55Z'));
    expect(Object.keys(sig(a, true)).length).toBe(Object.keys(sa).length + 1);
    // the ones that used to follow the clock are in force all day (STAR restriction, ILS, runway restriction)
    for (const id of ['A5177/26', 'A5120/26', 'C4410/26']) {
      for (const [list, at] of [[a, '2026-12-07T10:00:20Z'], [c, '2026-12-07T22:47:55Z']] as const) {
        const n = list.find(x => x.id === id);
        expect(n, id).toBeDefined();
        expect(isActiveAt(n!, Date.parse(at)), `${id} at ${at}`).toBe(true);
      }
    }
  });
});
