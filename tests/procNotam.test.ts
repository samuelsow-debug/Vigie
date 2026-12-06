// SID and STAR NOTAMs (1.45) — wording in the forms seen live in CFPS, with invented procedure names.
import { describe, expect, it } from 'vitest';
import { procNameKey, procNotam, procNotams, procSummary } from '../shared/procNotam';
import type { Notam } from '../shared/types';

const notam = (text: string, qcode: string | null = null, extra: Partial<Notam> = {}): Notam =>
  ({ id: 'X1/26', kind: 'N', relation: 'AD', qcode, text, intervals: [], ...extra } as unknown as Notam);
const read = (text: string, q: string | null = null) => { const p = procNotam(notam(text, q)); return p && { kinds: p.kinds, names: p.names, effect: p.effect, sum: procSummary(p) }; };

describe('SID and STAR NOTAMs', () => {
  it('names and kinds from the text and the Q-code', () => {
    expect(read('AMEND PUBLICATIONS: TESTA NINE DEP AND SAMPLE FOUR DEP: DEP RTE DESCRIPTION: RWY 08R: OBST NOTE TO READ: TREES TO 66 ASL', 'PDCH')).toEqual({
      kinds: ['sid'], names: [{ kind: 'sid', name: 'TESTA NINE' }, { kind: 'sid', name: 'SAMPLE FOUR' }], effect: 'amended', sum: 'SID TESTA NINE, SAMPLE FOUR' });
    expect(read('DUE XYZ DME U/S . STAR OKAPI FOUR ARR: NON GNSS EQUIPPED ACFT: NOT AUTH STAR ZEBRA SEVEN ARR: NON GNSS EQUIPPED ACFT: NOT AUTH', 'PAAU')).toEqual({
      kinds: ['star'], names: [{ kind: 'star', name: 'OKAPI FOUR' }, { kind: 'star', name: 'ZEBRA SEVEN' }], effect: 'restricted', sum: 'STAR OKAPI FOUR, ZEBRA SEVEN' });
    expect(read('ALL RNAV STARS NOT AVBL', 'PAAU')?.sum).toBe('STAR');
    expect(read('SID PROCEDURES: EXPECT RADAR VECTORS', 'PDXX')).toMatchObject({ kinds: ['sid'], effect: 'other' });
    expect(read('TESTA4 DEP SUSPENDED')).toMatchObject({ names: [{ kind: 'sid', name: 'TESTA FOUR' }], effect: 'restricted' });
    expect(read('OKAPI FOUR (RNAV) ARR AND TESTA NINE DEP AMENDED')?.sum).toBe('STAR OKAPI FOUR · SID TESTA NINE');
    expect(procNameKey('okapi  4')).toBe('OKAPI FOUR');
  });
  it('not SID/STAR notices', () => {
    expect(read('AMEND PUBLICATION: ILS CAT II RWY 06L APCH: MINIMA TO READ: 200 (100) RVR 12', 'PMCH')).toBeNull();
    expect(read('RNAV (GNSS) X RWY 24R APCH: LNAV MINIMA TO READ: 580 (474) 1', 'PICH')).toBeNull();
    expect(read('ENGINE RUN-UPS MUST BE CONDUCTED ON TWYS. START UP CLEARANCE REQUIRED', 'FAXX')).toBeNull();
    expect(read('RWY 06L CLSD', 'MRLC')).toBeNull();
    expect(procNotams([notam('STAR OKAPI FOUR ARR NOT AUTH', 'PAAU', { relation: 'FIR' }), notam('STAR OKAPI FOUR ARR NOT AUTH', 'PAAU', { kind: 'C' })])).toEqual([]);
  });
});
