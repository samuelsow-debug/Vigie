import { describe, expect, it } from 'vitest';
import { admClosuresAtTime, closedItems, type AdmData } from '../shared/aerodrome';
import { parseNotam } from '../shared/notam';

// Wording encountered in a multi-subject CYUL notice. Identifiers, validity and geometry below are test data.
const MULTI = `TWY BM1, TWY BM2 AND TWY B4,
 TWY MT BTN APN AND TWY BM2,
 TWY B BTN HOLDING BAY 06L AND TWY I ,
 TWY C BTN TWY MT AND 1035FT WEST TWY E CLSD.`;
const at = Date.parse('2026-12-15T14:41:00Z');
const d: AdmData = {
  v: 2, icao: 'CYUL', fetchedAt: '2026-12-14T00:00:00Z', source: 'invented test geometry',
  ways: ['BM1', 'BM2', 'B4', 'MT', 'B', 'C', 'I', 'E'].map((ref, i) => ({
    k: 'twy', ref, c: [-75, 45 + i * .001, -74.97, 45 + i * .001],
  })),
};
function notice(text: string) {
  const n = parseNotam(`(E9001/26 NOTAMN\nQ) CZUL/QMXLC/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) 2612140000 C) 2612200000\nE) ${text})`, { queriedFor: 'CYUL', source: 'test' });
  if (!n) throw new Error('Invalid test NOTAM');
  return n;
}

describe('multi-subject taxiway closure parsing', () => {
  it('retains the three whole subjects and the three complete partial qualifiers before a shared CLSD', () => {
    const items = closedItems(MULTI, 'TWY');
    expect(items.map(x => x.ref).sort()).toEqual(['B', 'B4', 'BM1', 'BM2', 'C', 'MT']);
    expect(items.filter(x => !x.between && !x.side).map(x => x.ref).sort()).toEqual(['B4', 'BM1', 'BM2']);
    expect(items.find(x => x.ref === 'MT')?.between).toEqual(['APN', 'TWY BM2']);
    expect(items.find(x => x.ref === 'B')?.between).toEqual(['HOLDING BAY 06L', 'TWY I']);
    expect(items.find(x => x.ref === 'C')?.between).toEqual(['TWY MT', '1035FT WEST TWY E']);
    expect(items.every(x => x.kind === 'twy' && !x.restricted)).toBe(true);
  });

  it('marks unknown apron, bay and distance boundaries as unplaced parts without closing their endpoints', () => {
    const closures = admClosuresAtTime(d, [notice(MULTI)], at);
    expect(closures).toHaveLength(6);
    expect(closures.filter(c => c.part === 'whole').map(c => c.ref).sort()).toEqual(['B4', 'BM1', 'BM2']);
    expect(closures.filter(c => c.part === 'unplaced').map(c => [c.ref, c.where])).toEqual([
      ['MT', 'BTN APN AND TWY BM2'],
      ['B', 'BTN HOLDING BAY 06L AND TWY I'],
      ['C', 'BTN TWY MT AND 1035FT WEST TWY E'],
    ]);
    expect(closures.every(c => c.lines.length === 1 && c.notam === 'E9001/26' && c.state === 'now')).toBe(true);
    expect(closures.some(c => ['I', 'E', '10', '06L'].includes(c.ref))).toBe(false);
  });

  it.each(['1035FT WEST TWY C', 'TWY C 1035FT WEST'])('does not resolve an offset boundary "%s" as a junction', boundary => {
    // B and C genuinely cross A. Truncating either offset spelling to "TWY C" would falsely place a segment.
    const geometry: AdmData = { ...d, ways: [
      { k: 'twy', ref: 'A', c: [-75, 45, -74.99, 45, -74.98, 45, -74.97, 45] },
      { k: 'twy', ref: 'B', c: [-74.99, 44.99, -74.99, 45, -74.99, 45.01] },
      { k: 'twy', ref: 'C', c: [-74.98, 44.99, -74.98, 45, -74.98, 45.01] },
    ] };
    const text = `TWY A BTN TWY B AND ${boundary} CLSD.`;
    expect(closedItems(text, 'TWY')).toEqual([{ kind: 'twy', ref: 'A', between: ['TWY B', boundary], restricted: false }]);
    expect(admClosuresAtTime(geometry, [notice(text)], at)).toMatchObject([{ ref: 'A', part: 'unplaced', where: `BTN TWY B AND ${boundary}` }]);
  });

  it('preserves the shared closure marker when CLSD comes before the partial qualifier', () => {
    expect(closedItems('TWY B, C AND TWY A CLOSED BTN TWY B AND TWY C', 'TWY')).toEqual([
      { kind: 'twy', ref: 'A', between: ['TWY B', 'TWY C'], restricted: false },
      { kind: 'twy', ref: 'B', restricted: false },
      { kind: 'twy', ref: 'C', restricted: false },
    ]);
  });

  it('keeps the complete partial qualifiers in the list when no diagram data is available', () => {
    const closures = admClosuresAtTime(null, [notice(MULTI)], at);
    expect(closures).toHaveLength(6);
    expect(closures.find(c => c.ref === 'C')).toMatchObject({ part: 'segment', where: 'BTN TWY MT AND 1035FT WEST TWY E', lines: [] });
  });
});
