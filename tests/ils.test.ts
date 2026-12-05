// ILS and CAT II/III (1.44) — NOTAM wording in the forms seen live in CFPS (runways and identifiers invented).
import { describe, expect, it } from 'vitest';
import { capIlsOf, capValidTo, endsIn, ilsImpact, ilsImpacts, levelFromProcs, normEnd, windowsIn } from '../shared/ils';
import type { AirportProcedures } from '../shared/procedures';
import type { Notam } from '../shared/types';

const ENDS = ['05', '23', '06L', '24R', '06R', '24L', '11', '29', '13', '31'];
const H = 3600_000, T0 = Date.parse('2026-12-07T00:00:00Z');
const notam = (text: string, qcode: string | null = null, start = T0 - 10 * H, end: number | null = T0 + 48 * H, extra: Partial<Notam> = {}): Notam =>
  ({ id: 'X1/26', kind: 'N', relation: 'AD', qcode, text, intervals: [{ start: new Date(start).toISOString(), end: end == null ? null : new Date(end).toISOString() }], ...extra } as unknown as Notam);
const eff = (text: string, q: string | null = null) => { const x = ilsImpact(notam(text, q), ENDS); return x && [x.effect, x.item, x.rwys, x.cond]; };

describe('ILS and CAT II/III', () => {
  it('levels from approach chart titles', () => {
    expect(levelFromProcs(['ILS RWY 06L', 'ILS CAT II RWY 06L', 'RNAV (GNSS) X RWY 06L'])).toBe('cat2');
    expect(levelFromProcs(['ILS RWY 05', 'ILS CAT II or III RWY 05'])).toBe('cat23');
    expect(levelFromProcs(['ILS RWY 15L', 'RNAV (GNSS) Z RWY 15L'])).toBe('ils');
    expect(levelFromProcs(['RNAV (GNSS) Z RWY 33'])).toBeNull();
    expect(normEnd('6l')).toBe('06L');
  });
  it('equipment from the chart titles, and the end of the chart cycle', () => {
    const src = 'Canada Air Pilot (TEST), charts effective 0901Z 29 OCT 2026 to 0901Z 24 DEC 2026, invented';
    expect(capValidTo(src)).toBe(Date.UTC(2026, 11, 24, 9, 1));
    const ap = (iaps: Array<[string, string[]]>) => ({ source: src, var: 0, wpts: {}, computed: [], stars: [], iaps: iaps.map(([rwy, names]) => ({ rwy, crs: 0, fixes: [], procs: names.map(name => ({ name, missed: '' })) })) } as AirportProcedures);
    const c = capIlsOf({ TEST: ap([['24R', ['ILS RWY 24R', 'ILS CAT II or III RWY 24R', 'RNAV (GNSS) Z RWY 24R']], ['6R', ['ILS CAT II RWY 06R']], ['33', ['RNAV (GNSS) Z RWY 33']]]), NONE: ap([['10', ['VOR RWY 10']]]) });
    expect(Object.keys(c)).toEqual(['TEST']);
    expect(c.TEST.rwys).toEqual({ '24R': { level: 'cat23', procs: ['ILS RWY 24R', 'ILS CAT II or III RWY 24R'] }, '06R': { level: 'cat2', procs: ['ILS CAT II RWY 06R'] } });
  });
  it('runway ends in the text, the airport’s own only', () => {
    expect(endsIn('ILS RWY 05 AND RWY 23 U/S', ENDS)).toEqual(['05', '23']);
    expect(endsIn('ALS 11 AND 29 U/S. APPLY PROC FOR HIGH INTST APCH LGT INOPERATIVE (AIP AD 2.22.4).', ENDS)).toEqual(['11', '29']);
    expect(endsIn('DME IXX 111.1MHZ/CH48X U/S', ENDS)).toEqual([]);
    expect(endsIn('RWY 06L/24R ILS U/S', ENDS)).toEqual(['06L', '24R']);
  });
  it('what each NOTAM takes away', () => {
    expect(eff('ILS RWY 13 U/S', 'ICAS')).toEqual(['ils', 'ILS', ['13'], 'U/S']);
    expect(eff('ILS RWY 05 AND RWY 23 U/S', 'ICAS')).toEqual(['ils', 'ILS', ['05', '23'], 'U/S']);
    expect(eff('ILS CAT II AND III APCH RWY 24L NOT AUTH DUE TO MAINT WARNING', 'PIAU')).toEqual(['cat23', 'CAT II/III', ['24L'], 'NOT AUTH']);
    expect(eff('CAT III OPS RWY 06L NOT AUTH')).toEqual(['cat3', 'CAT III', ['06L'], 'NOT AUTH']);
    expect(eff('ILS RWY 24R GP U/S')).toEqual(['gp', 'GP', ['24R'], 'U/S']);
    expect(eff('LOC RWY 06R UNREL')).toEqual(['ils', 'LOC', ['06R'], 'UNREL']);
    expect(eff('EXAMPLE DME IXX 111.1MHZ/CH48X U/S', 'IDAS')).toEqual(['aid', 'DME IXX', [], 'U/S']);
    expect(eff('ILS RWY 06L DME U/S')).toEqual(['aid', 'DME', ['06L'], 'U/S']);
    expect(eff('RVR 13 NOT AVBL', 'FTAS')).toEqual(['support', 'RVR', ['13'], 'NOT AVBL']);
    expect(eff('LOW INTST APCH LGT RWY 11 AND 29 U/S', 'LAAS')).toEqual(['support', 'ALS', ['11', '29'], 'U/S']);
    expect(eff('ALS 23 FLASHING OUT OF SEQUENCE', 'LFXX')?.slice(0, 3)).toEqual(['support', 'ALS', ['23']]);
    expect(eff('RWY 06L TDZ LGT U/S')).toEqual(['support', 'TDZ LGT', ['06L'], 'U/S']);
  });
  it('not outages: chart amendments, new minima, lights that are not the airport’s, other subjects', () => {
    expect(eff('AMEND PUBLICATION: ILS CAT II RWY 06L APCH: MINIMA TO READ: 200 (100) RVR 12', 'PMCH')).toBeNull();
    expect(eff('ILS RWY 06L APCH: LOC/DME MINIMA TO READ: 980 (445) 1 RVR 50', 'PMCH')).toBeNull();
    expect(eff('MULTIPLE FLASHING STROBE LGT LOCATED APRX 3NM SE AD. SHOULD NOT BE MISTAKEN FOR AD APCH LGT.', 'LAXX')).toBeNull();
    expect(eff('RWY 06L CLSD', 'MRLC')).toBeNull();
    // a VOR/DME is not the ILS's (forms seen live; identifiers invented)
    expect(eff('EXAMPLE VOR/DME XYZ 116.3MHZ/CH110X U/S', 'NMAS')).toBeNull();
    expect(eff('DUE XYZ DME U/S . STAR EXAMPLE FOUR ARR: NON GNSS EQUIPPED ACFT: NOT AUTH', 'PAAU')).toBeNull();
    expect(ilsImpacts([notam('ILS RWY 13 U/S', 'ICAS', T0, null, { relation: 'FIR' }), notam('ILS RWY 13 U/S', 'ICAS', T0, null, { kind: 'C' })], ENDS)).toEqual([]);
  });
  it('the parts of the active periods inside a day', () => {
    const day = [T0, T0 + 24 * H] as const;
    expect(windowsIn(notam('x', null, T0 - 5 * H, T0 + 30 * H), ...day)).toEqual([{ start: T0, end: T0 + 24 * H, fromBefore: true, toAfter: true }]);
    expect(windowsIn(notam('x', null, T0 + 5 * H, T0 + 11 * H), ...day)).toEqual([{ start: T0 + 5 * H, end: T0 + 11 * H, fromBefore: false, toAfter: false }]);
    expect(windowsIn(notam('x', null, T0 + 30 * H, null), ...day)).toEqual([]);
    expect(windowsIn(notam('x', null, T0 + 20 * H, null), ...day)).toEqual([{ start: T0 + 20 * H, end: T0 + 24 * H, fromBefore: false, toAfter: true }]);
  });
});
