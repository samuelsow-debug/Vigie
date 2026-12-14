import { describe, expect, it } from 'vitest';
import { admClosures, admClosuresAtTime, type AdmData } from '../shared/aerodrome';
import { parseNotam } from '../shared/notam';

// Deliberately invented geometry. Taxiway A crosses B and C at its interior points,
// so a timed partial closure can be checked independently of any real airport data.
const d: AdmData = {
  v: 2, icao: 'CYUL', fetchedAt: '2026-12-01T00:00:00Z', source: 'test fixture',
  ways: [
    { k: 'rwy', ref: '06/24', c: [-75, 45, -74.97, 45] },
    { k: 'twy', ref: 'A', c: [-75, 45.002, -74.99, 45.002, -74.98, 45.002, -74.97, 45.002] },
    { k: 'twy', ref: 'B', c: [-74.99, 45, -74.99, 45.002, -74.99, 45.004] },
    { k: 'twy', ref: 'C', c: [-74.98, 45, -74.98, 45.002, -74.98, 45.004] },
  ],
};
const ms = (iso: string) => Date.parse(iso);
function notice(id: string, text: string, schedule = 'DLY 0500-0700', q = 'MRLC') {
  const n = parseNotam(`(${id} NOTAMN\nQ) CZUL/Q${q}/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) 2612010000 C) 2612041200\n${schedule ? `D) ${schedule}\n` : ''}E) ${text})`, { queriedFor: 'CYUL', source: 'test' });
  if (!n) throw new Error('Invalid test NOTAM');
  return n;
}

describe('airport diagram at the timeline cursor', () => {
  it('uses the exact start-inclusive/end-exclusive instant instead of a look-ahead preview', () => {
    const n = notice('A0001/26', 'RWY 06/24 CLSD.');
    const before = ms('2026-12-01T05:00:00Z') - 1;
    // The live diagram still previews this future closure, but the inspected instant does not.
    expect(admClosures(d, [n], before)[0].state).toBe('later');
    expect(admClosuresAtTime(d, [n], before)).toEqual([]);
    expect(admClosuresAtTime(d, [n], before + 1)).toMatchObject([{ ref: '06/24', state: 'now', part: 'whole' }]);
    expect(admClosuresAtTime(d, [n], ms('2026-12-01T06:59:59.999Z'))).toHaveLength(1);
    expect(admClosuresAtTime(d, [n], ms('2026-12-01T07:00:00Z'))).toEqual([]);
  });

  it('reopens between daily periods and applies the next period when the cursor reaches it', () => {
    const n = notice('A0002/26', 'RWY 06/24 CLSD.');
    expect(n.scheduleParsed).toBe(true);
    expect(admClosuresAtTime(d, [n], ms('2026-12-02T04:59:59Z'))).toEqual([]);
    const next = admClosuresAtTime(d, [n], ms('2026-12-02T05:00:00Z'));
    expect(next).toMatchObject([{ start: '2026-12-02T05:00:00.000Z', end: '2026-12-02T07:00:00.000Z' }]);
    expect(admClosuresAtTime(d, [n], ms('2026-12-02T07:00:00Z'))).toEqual([]);
    expect(admClosuresAtTime(d, [n], ms('2026-12-05T05:00:00Z'))).toEqual([]);
  });

  it('keeps a partial taxiway closure on the named stretch while the runway has a different schedule', () => {
    const rwy = notice('A0003/26', 'RWY 06/24 CLSD.');
    const twy = notice('A0004/26', 'TWY A BTN TWY B AND TWY C CLSD.', 'DLY 0600-0800', 'MXLC');
    const both = admClosuresAtTime(d, [rwy, twy], ms('2026-12-02T06:00:00Z'));
    expect(both.map(c => c.kind)).toEqual(['rwy', 'twy']);
    expect(both[1]).toMatchObject({ ref: 'A', part: 'segment', where: 'BTN TWY B AND TWY C' });
    expect(both[1].lines).toEqual([[-74.99, 45.002, -74.98, 45.002]]);
    expect(admClosuresAtTime(d, [rwy, twy], ms('2026-12-02T07:00:00Z')).map(c => c.notam)).toEqual(['A0004/26']);
    expect(admClosuresAtTime(d, [rwy, twy], ms('2026-12-02T08:00:00Z'))).toEqual([]);
  });

  it('distinguishes a conditional restriction from an unconditional closure at the selected time', () => {
    const n = notice('A0005/26', 'TWY B CLSD TO ACFT WINGSPAN MORE THAN 118FT.', 'DLY 0500-0700', 'MXLC');
    expect(admClosuresAtTime(d, [n], ms('2026-12-01T06:00:00Z'))).toMatchObject([{ state: 'restricted', ref: 'B' }]);
    expect(admClosuresAtTime(d, [n], ms('2026-12-01T07:00:00Z'))).toEqual([]);
  });

  it('does not turn an undecoded schedule into a definite red closure or mutate its source notice', () => {
    const n = notice('A0006/26', 'TWY A CLSD.', 'HJ EXC MON AND BY PRIOR NOTIFICATION', 'MXLC');
    expect(n.scheduleParsed).toBe(false);
    const original = JSON.stringify(n);
    const selected = admClosuresAtTime(d, [n], ms('2026-12-02T06:00:00Z'));
    expect(selected).toMatchObject([{ ref: 'A', state: 'restricted', scheduleUnknown: true, notam: 'A0006/26' }]);
    expect(JSON.stringify(n)).toBe(original);
    // Keep the older live renderer's behavior independent from the new inspection wrapper.
    expect(admClosures(d, [n], ms('2026-12-02T06:00:00Z'))[0].state).toBe('now');
  });

  it('keeps active unmapped facilities available in the list instead of claiming no restrictions', () => {
    const n = notice('A0007/26', 'TWY Q CLSD.', '', 'MXLC');
    expect(admClosuresAtTime(d, [n], ms('2026-12-01T06:00:00Z'))).toMatchObject([{ ref: 'Q', state: 'now', lines: [] }]);
    expect(admClosuresAtTime(null, [n], ms('2026-12-01T06:00:00Z'))).toMatchObject([{ ref: 'Q', state: 'now', lines: [] }]);
  });
});
