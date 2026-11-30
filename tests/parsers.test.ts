import { describe, expect, it } from 'vitest';
import { parseMetar } from '../shared/metar';
import { overlaysAt, parseTaf, prevailingAt } from '../shared/taf';
import { expandSchedule, extractRsc, parseNotam, resolveNotamSet } from '../shared/notam';
import { arrivalRunways, configSignature, departureRunways, parseAtis, selectArrivalBulletin } from '../shared/atis';
import { components, hasTailwind, runwayWind } from '../shared/wind';
import { __setRuntimePdstForTest, ageLabel, dayKey, shortTime, startOfDay, tzAbbrev, tzOffsetMin } from '../shared/tz';
import { describeWx } from '../shared/elements';
import { classify } from '../shared/notam';

// Reference "now" matching the live samples captured on 2026-11-30 ~01:00Z
const REF = new Date('2026-11-30T01:05:00Z');

describe('METAR (live samples captured 2026-11-30 from aviationweather.gov and CFPS)', () => {
  it('parses a CYUL METAR: VFR, SCT/FEW not a ceiling, BKN170 ceiling', () => {
    const m = parseMetar('METAR CYUL 300000Z 14006KT 15SM FEW028 BKN170 06/05 A2989 RMK SC2AC5 SLP125', REF)!;
    expect(m.station).toBe('CYUL');
    expect(m.time).toBe('2026-11-30T00:00:00.000Z');
    expect(m.wind).toMatchObject({ dir: 140, speed: 6, gust: null });
    expect(m.vis?.sm).toBe(15);
    expect(m.ceilingFt).toBe(17000);
    expect(m.cat.cat).toBe('VFR');
    expect(m.altimInHg).toBe(29.89);
    expect(m.tempC).toBe(6);
  });
  it('handles CFPS "=" terminator and multiple BKN layers', () => {
    const m = parseMetar('METAR CYUL 300100Z 16007KT 15SM FEW030 BKN038 BKN180 BKN250 07/05 A2988 RMK CF1SC5AC1CI1 CF TR CI TR SLP122=', REF)!;
    expect(m.ceilingFt).toBe(3800);
    expect(m.cat.cat).toBe('VFR');
    expect(m.remarks.startsWith('CF1SC5')).toBe(true);
  });
  it('MVFR by ceiling with gusts and negative temperature (CYYT SPECI)', () => {
    const m = parseMetar('SPECI CYYT 300047Z 01013G20KT 15SM OVC025 M00/M03 A2983 RMK SC8 SLP109', REF)!;
    expect(m.type).toBe('SPECI');
    expect(m.wind).toMatchObject({ dir: 10, speed: 13, gust: 20 });
    expect(m.cat).toMatchObject({ cat: 'MVFR', drivers: ['ceiling'] });
    expect(m.tokens.find(t => t.text === 'OVC025')?.drives).toBe('MVFR');
    expect(m.tokens.find(t => t.text === '15SM')?.drives).toBeUndefined();
    expect(m.dewC).toBe(-3);
  });
  it('rain showers + mist with 6SM is still VFR (CYYZ SPECI)', () => {
    const m = parseMetar('SPECI CYYZ 300014Z 12006KT 6SM SHRA BR OVC042 08/05 A2971 RMK SC8 CVCTV CLD EMBD SLP068', REF)!;
    expect(m.wx).toEqual(['SHRA', 'BR']);
    expect(m.cat.cat).toBe('VFR');
  });
  it('scattered low cloud is never a ceiling', () => {
    const m = parseMetar('METAR CYXX 301200Z 27010KT 3SM BR SCT004 BKN050 02/01 A2990', REF)!;
    expect(m.ceilingFt).toBe(5000);
    expect(m.cat).toMatchObject({ cat: 'MVFR', byVis: 'MVFR', byCeiling: 'VFR', drivers: ['vis'] });
    expect(m.tokens.find(t => t.text === 'SCT004')?.drives).toBeUndefined();
    expect(m.tokens.find(t => t.text === '3SM')?.drives).toBe('MVFR');
  });
  it('fractional and two-part visibilities', () => {
    expect(parseMetar('METAR CYXX 301200Z 27010KT 1 1/2SM -SN OVC012 M02/M03 A2990', REF)!.cat.cat).toBe('IFR');
    const l = parseMetar('METAR CYXX 301200Z 00000KT M1/4SM FG VV001 01/01 A3010', REF)!;
    expect(l.vis).toMatchObject({ sm: 0.25, minus: true });
    expect(l.wind?.calm).toBe(true);
    expect(l.cat).toMatchObject({ cat: 'LIFR', drivers: ['vis', 'ceiling'] });
    expect(l.ceilingFt).toBe(100);
  });
  it('variable winds', () => {
    expect(parseMetar('METAR CYXX 301200Z VRB03KT 15SM SKC 01/M05 A3010', REF)!.wind).toMatchObject({ variable: true, dir: null, speed: 3 });
    expect(parseMetar('METAR CYXX 301200Z 24012G22KT 210V270 15SM FEW040 01/M05 A3010', REF)!.wind).toMatchObject({ dir: 240, varFrom: 210, varTo: 270, gust: 22 });
  });
  it('resolves day-of-month across a month boundary', () => {
    const m = parseMetar('METAR CYUL 302300Z 14006KT 15SM FEW028 06/05 A2989', new Date('2026-12-01T00:10:00Z'))!;
    expect(m.time).toBe('2026-11-30T23:00:00.000Z');
  });
});

// Synthetic TAF built on the real CYUL header line captured 2026-11-30 (body groups are invented test data).
const TAF_TEXT = `TAF CYUL 292340Z 3000/0106 14005KT P6SM FEW030 OVC140
     BECMG 3003/3005 12012KT
     TEMPO 3006/3012 3SM -RA BR OVC020
     FM301200 18015G25KT 2SM -RA BR OVC008
     PROB30 3014/3018 1/2SM FG VV002
     FM302000 27015G28KT P6SM SCT030 BKN060
     PROB40 TEMPO 0100/0106 4SM -SHSN BKN025
     RMK NXT FCST BY 300300Z=`;

describe('TAF groups and timeline', () => {
  const taf = parseTaf(TAF_TEXT, REF)!;
  it('header, validity across month end', () => {
    expect(taf.station).toBe('CYUL');
    expect(taf.issued).toBe('2026-11-29T23:40:00.000Z');
    expect(taf.validFrom).toBe('2026-11-30T00:00:00.000Z');
    expect(taf.validTo).toBe('2026-12-01T06:00:00.000Z');
    expect(taf.remarks).toBe('NXT FCST BY 300300Z');
  });
  it('separates group kinds including PROB40 TEMPO', () => {
    expect(taf.groups.map(g => g.kind + (g.prob ?? '') + (g.probTempo ? 'T' : ''))).toEqual(['BASE', 'BECMG', 'TEMPO', 'FM', 'PROB30', 'FM', 'PROB40T']);
  });
  it('prevailing timeline excludes TEMPO/PROB and models BECMG as a transition', () => {
    const kinds = taf.prevailing.map(s => `${s.from.slice(8, 13)}-${s.to.slice(8, 13)}${s.transition ? '~' : ''}:${s.cat.cat}`);
    expect(kinds).toEqual(['30T00-30T03:VFR', '30T03-30T05~:VFR', '30T05-30T12:VFR', '30T12-30T20:IFR', '30T20-01T06:VFR']);
    // during TEMPO the prevailing state is still VFR; the TEMPO overlay is IFR
    expect(prevailingAt(taf, '2026-11-30T08:00:00Z')!.cat.cat).toBe('VFR');
    expect(overlaysAt(taf, '2026-11-30T08:00:00Z').map(g => [g.kind, g.cat.cat])).toEqual([['TEMPO', 'MVFR']]);
  });
  it('BECMG merges only stated elements (wind changes, clouds kept)', () => {
    const seg = prevailingAt(taf, '2026-11-30T06:00:00Z')!;
    expect(seg.cond.wind).toMatchObject({ dir: 120, speed: 12 });
    expect(seg.cond.clouds.map(c => c.cover + c.baseFt)).toEqual(['FEW3000', 'OVC14000']);
  });
  it('PROB30 is LIFR but prevailing stays IFR', () => {
    expect(prevailingAt(taf, '2026-11-30T15:00:00Z')!.cat.cat).toBe('IFR');
    const p = overlaysAt(taf, '2026-11-30T15:00:00Z')[0];
    expect(p.kind).toBe('PROB');
    expect(p.prob).toBe(30);
    expect(p.cat.cat).toBe('LIFR');
  });
  it('nothing is returned outside the TAF validity', () => {
    expect(prevailingAt(taf, '2026-12-01T07:00:00Z')).toBeNull();
  });
});

// Real NOTAMs captured from CFPS on 2026-11-30 (raw text reconstructed line by line from the retrieved items).
const E7504 = `(E7504/26 NOTAMN
Q) CZUL/QMRLC/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2612010500 C) 2612091100
D) DEC 01-04 08-09 0500-1100
E) RWY 06R/24L CLSD.

FR:
RWY 06R/24L CLSD.)`;
const S0920 = `(S0920/26 NOTAMR S0873/26
Q) CZUL/QFAXX/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2611292145 C) 2611300545
E) RSC 06L 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.
RSC 24R 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.
RSC 06R 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.
RSC 24L 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.
ADDN NON-GRF/TALPA INFO:
CRFI 06L NR/NR/NR.

FR:
RSC 06L 6/6/6 SECHE, SECHE, SECHE.)`;
const E7441 = `(E7441/26 NOTAMR E5618/26
Q) CZUL/QFALT/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2611261433 C) 2702261000
E) AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN 213FT

FR:
AD NON AVBL POUR ACFT ENVERGURE PLUS GRANDE QUE 213FT)`;
const H6790 = `(H6790/26 NOTAMR H4551/26
Q) CZXX/QOECH/IV/NBO/E/000/999/5440N06941W999
A) CZUL CZQM CZQX B) 2610131852 C) 2701111800EST
E) AIRCRAFT OPERATED BY ... PROHIBITED.

FR:
...)`;

describe('NOTAM parsing (CFPS ICAO format)', () => {
  const opts = { queriedFor: 'CYUL', source: 'cfps' };
  it('runway closure with recurring schedule', () => {
    const n = parseNotam(E7504, opts)!;
    expect(n).toMatchObject({ id: 'E7504/26', kind: 'N', fir: 'CZUL', qcode: 'MRLC', category: 'RWY_CLOSURE', relation: 'AD', scheduleParsed: true });
    expect(n.subjects).toContain('RWY 06R/24L');
    expect(n.textFr).toBe('RWY 06R/24L CLSD.');
    expect(n.intervals.map(i => i.start.slice(5, 13) + '>' + i.end!.slice(11, 13))).toEqual(['12-01T05>11', '12-02T05>11', '12-03T05>11', '12-04T05>11', '12-08T05>11', '12-09T05>11']);
  });
  it('RSC NOTAMR with replacement reference', () => {
    const n = parseNotam(S0920, opts)!;
    expect(n).toMatchObject({ kind: 'R', ref: 'S0873/26', category: 'RSC' });
    const r = extractRsc(n);
    expect(r.map(x => `${x.rwy}:${x.codes}`)).toEqual(['06L:6/6/6', '24R:6/6/6', '06R:6/6/6', '24L:6/6/6']);
    expect(r[0].desc).toBe('DRY, DRY, DRY');
  });
  it('aerodrome restriction is not a runway closure', () => {
    expect(parseNotam(E7441, opts)!.category).toBe('AD');
  });
  it('FIR notice with estimated end', () => {
    const n = parseNotam(H6790, opts)!;
    expect(n).toMatchObject({ relation: 'FIR', endEst: true, category: 'AIRSPACE' });
    expect(n.end).toBe('2027-01-11T18:00:00.000Z');
  });
  it('permanent notices have no end', () => {
    const n = parseNotam(E7441.replace('C) 2702261000', 'C) PERM'), opts)!;
    expect(n).toMatchObject({ perm: true, end: null });
  });
});

describe('NOTAM schedules', () => {
  it('daily window crossing midnight', () => {
    const r = expandSchedule('DLY 2300-0500', '2026-12-01T00:00:00.000Z', '2026-12-03T06:00:00.000Z');
    expect(r.parsed).toBe(true);
    expect(r.intervals.map(i => `${i.start.slice(8, 13)}-${i.end!.slice(8, 13)}`)).toEqual(['01T00-01T05', '01T23-02T05', '02T23-03T05']);
  });
  it('weekday ranges (MON-FRI)', () => {
    // 2026-12-04 is a Friday, 05 Sat, 06 Sun, 07 Mon
    const r = expandSchedule('MON-FRI 0300-1100', '2026-12-04T00:00:00.000Z', '2026-12-08T00:00:00.000Z');
    expect(r.intervals.map(i => i.start.slice(8, 10))).toEqual(['04', '07']);
  });
  it('explicit date spanning form', () => {
    const r = expandSchedule('DEC 01 2300-DEC 02 0500', '2026-12-01T00:00:00.000Z', '2026-12-02T06:00:00.000Z');
    expect(r.intervals).toEqual([{ start: '2026-12-01T23:00:00.000Z', end: '2026-12-02T05:00:00.000Z' }]);
  });
  it('unsupported schedules are flagged and never hidden', () => {
    const r = expandSchedule('SR-SS', '2026-12-01T00:00:00.000Z', '2026-12-05T00:00:00.000Z');
    expect(r.parsed).toBe(false);
    expect(r.intervals).toEqual([{ start: '2026-12-01T00:00:00.000Z', end: '2026-12-05T00:00:00.000Z' }]);
  });
  it('comma-separated date list keeps month context', () => {
    const r = expandSchedule('DEC 01 0500-0700, 03 1200-1400', '2026-12-01T00:00:00.000Z', '2026-12-05T00:00:00.000Z');
    expect(r.intervals.map(i => i.start.slice(8, 13))).toEqual(['01T05', '03T12']);
  });
});

describe('NOTAM collection: replacement, cancellation, expiry', () => {
  const opts = { queriedFor: 'CYUL', source: 'cfps' };
  const mk = (id: string, head: string, b: string, c: string) =>
    parseNotam(`(${id} ${head}\nQ) CZUL/QMRLC/IV/NBO/A/000/999/4528N07344W005\nA) CYUL B) ${b} C) ${c}\nE) RWY 06L/24R CLSD.)`, opts)!;
  it('NOTAMR removes the replaced notice, NOTAMC removes the cancelled one, expired notices drop out', () => {
    const now = new Date('2026-11-30T12:00:00Z');
    const list = [
      mk('E1000/26', 'NOTAMN', '2612010000', '2612020000'),
      mk('E1001/26', 'NOTAMR E1000/26', '2612010000', '2612030000'),
      mk('E1002/26', 'NOTAMN', '2612050000', '2612060000'),
      mk('E1003/26', 'NOTAMC E1002/26', '2611301100', '2611301100'),
      mk('E0999/26', 'NOTAMN', '2611290000', '2611300600'), // expired at 06Z
    ];
    const r = resolveNotamSet(list, now);
    expect(r.active.map(n => n.id)).toEqual(['E1001/26']);
    expect(r.replaced).toEqual([{ old: 'E1000/26', by: 'E1001/26' }]);
    expect(r.cancelled).toContain('E1002/26');
    expect(r.expired).toContain('E0999/26');
  });
});

describe('ATIS parsing', () => {
  it('arrival bulletin with explicit landing runways', () => {
    const b = parseAtis('CYYZ ARR ATIS Y 0100Z 10006KT 8SM -SHRA OVC042 07/05 A2971. APCH ILS RWY 05 OR RNAV Z RWY 06L. LDG RWY 05 AND 06L. INFORM TORONTO ARRIVAL ON INITIAL CONTACT YOU HAVE INFO Y.', { source: 'test', ref: REF });
    expect(b).toMatchObject({ station: 'CYYZ', kind: 'ARR', letter: 'Y', broadcastTime: '2026-11-30T01:00:00.000Z', arrInferred: false });
    expect(arrivalRunways(b)).toEqual(['05', '06L']);
    expect(departureRunways(b)).toEqual([]);
  });
  it('"LDG AND DEP RWY 23 AND 24R" applies both runways to both operations', () => {
    const b = parseAtis('CYUL ATIS INFO K 2300Z. 23012KT 15SM FEW030 06/M01 A3002. LDG AND DEP RWY 23 AND 24R.', { source: 'test', ref: REF });
    expect(b.kind).toBe('COMBINED');
    expect(b.bothRunways).toEqual(['23', '24R']);
    expect(arrivalRunways(b)).toEqual(['23', '24R']);
    expect(departureRunways(b)).toEqual(['23', '24R']);
    expect(b.broadcastTime).toBe('2026-11-29T23:00:00.000Z');
  });
  it('departure runways only when stated', () => {
    const b = parseAtis('CYYZ ARR ATIS Z 0200Z. LDG RWY 23 AND 24R. DEP RWY 24L.', { source: 'test', ref: REF });
    expect(arrivalRunways(b)).toEqual(['23', '24R']);
    expect(departureRunways(b)).toEqual(['24L']);
  });
  it('phonetic letters, spelled-out runways, WEATHER AT HHMM ZULU', () => {
    const b = parseAtis('MONTREAL TRUDEAU ARRIVAL INFORMATION KILO WEATHER AT 0000 ZULU. LANDING RUNWAYS 24R AND 24L.', { station: 'CYUL', source: 'test', ref: REF });
    expect(b).toMatchObject({ kind: 'ARR', letter: 'K', broadcastTime: '2026-11-30T00:00:00.000Z' });
    expect(arrivalRunways(b)).toEqual(['24R', '24L']);
  });
  it('approach-only statements are flagged as inferred', () => {
    const b = parseAtis('CYVR ARR ATIS B 0100Z. IFR APCH ILS RWY 26L AND 26R.', { source: 'test', ref: REF });
    expect(b.arrInferred).toBe(true);
    expect(arrivalRunways(b)).toEqual(['26L', '26R']);
  });
  it('CAT II/III only when explicitly reported', () => {
    const low = parseAtis('CYYZ ARR ATIS A 0100Z 00000KT M1/4SM FG VV001. LDG RWY 05.', { source: 'test', ref: REF });
    expect(low.cat23.reported).toBe(false);
    const yes = parseAtis('CYYZ ARR ATIS B 0100Z. CAT II/III OPS IN PROGRESS RWY 05. LDG RWY 05.', { source: 'test', ref: REF });
    expect(yes.cat23.reported).toBe(true);
    const no = parseAtis('CYYZ ARR ATIS C 0100Z. CAT III NOT AVBL. LDG RWY 05.', { source: 'test', ref: REF });
    expect(no.cat23).toMatchObject({ reported: false, negative: true });
  });
});

// Real ARINC Web D-ATIS bulletins captured 2026-11-30 ~0100Z (line wrapping as delivered).
const ARINC_CYEG = `CYEG ARR ATIS B
0100Z 26002KT 20SM CIG
BKN150 BKN250 M04/M05
A2973 APCH RNAV Z OR Y
RWYS 02 AND 30. LDG AND
DEP RWY 02 AND 30. SIMUL
APPROACHES MAY BE IN
EFCT. . INFORM CYEG ATC
INFO B`;
const ARINC_CYYZ = `CYYZ ARR ATIS Z
0100Z 12005KT 6SM -RA BR
APCH PRI ILS RWY 06R,
AND SRY ILS RWY 05,
SIMUL PRLL APCH IN EFCT.
LDG RWY 06R AND 05 DEP RWY 05.
HIGH INTST RWY OPS INPR, ALL ARRG AND
DEPARTING ACFT SHUD PLAN MNM RWY OCCUPANCY TIME.`;
const ARINC_CYOW = `CYOW ARR ATIS V
0100Z
APCH RNAV Z OR Y OR ILS RWY 07, INFORM ARRL OF REQ APCH ON INITIAL CTC.
LDG AND DEP RWY 07.`;

describe('ARINC D-ATIS real bulletins', () => {
  it('CYEG: line-wrapped "LDG AND / DEP RWY 02 AND 30" applies to both', () => {
    const b = parseAtis(ARINC_CYEG, { source: 'arinc', ref: REF });
    expect(b).toMatchObject({ station: 'CYEG', kind: 'ARR', letter: 'B', broadcastTime: '2026-11-30T01:00:00.000Z' });
    expect(b.bothRunways).toEqual(['02', '30']);
    expect(departureRunways(b)).toEqual(['02', '30']);
    expect(b.cat23.reported).toBe(false);
  });
  it('CYYZ: "LDG RWY 06R AND 05 DEP RWY 05" in one sentence', () => {
    const b = parseAtis(ARINC_CYYZ, { source: 'arinc', ref: REF });
    expect(b).toMatchObject({ kind: 'ARR', letter: 'Z' });
    expect(arrivalRunways(b)).toEqual(['06R', '05']);
    expect(departureRunways(b)).toEqual(['05']);
    expect(b.approaches.length).toBeGreaterThan(0);
  });
  it('CYOW: arrival bulletin with combined landing/departure statement', () => {
    const b = parseAtis(ARINC_CYOW, { source: 'arinc', ref: REF });
    expect(b).toMatchObject({ kind: 'ARR', letter: 'V' });
    expect(arrivalRunways(b)).toEqual(['07']);
    expect(departureRunways(b)).toEqual(['07']);
  });
});

describe('ATIS source selection (broadcast time, not retrieval time)', () => {
  const mk = (src: string, text: string, retrievedAt: string) => parseAtis(text, { source: src, retrievedAt, ref: REF });
  it('newest broadcast wins even if retrieved earlier', () => {
    const old = mk('atisguru', 'CYUL ARR ATIS K 2200Z. LDG RWY 24R.', '2026-11-30T01:04:00Z');
    const neu = mk('aeroview', 'CYUL ARR ATIS M 0100Z. LDG RWY 06L.', '2026-11-30T01:01:00Z');
    const s = selectArrivalBulletin([old, neu], { now: REF, staleMin: 75 });
    expect(s.selected?.source).toBe('aeroview');
    expect(s.selected?.letter).toBe('M');
  });
  it('separate arrival bulletin preferred over a newer combined one; combined used when no arrival exists', () => {
    const arr = mk('a', 'CYYZ ARR ATIS K 0030Z. LDG RWY 05.', REF.toISOString());
    const comb = mk('b', 'CYYZ ATIS INFO L 0100Z. LDG AND DEP RWY 06L.', REF.toISOString());
    expect(selectArrivalBulletin([arr, comb], { now: REF, staleMin: 75 }).selected?.letter).toBe('K');
    const s = selectArrivalBulletin([comb], { now: REF, staleMin: 75 });
    expect(s.selected?.letter).toBe('L');
    expect(s.reason).toMatch(/combined/);
  });
  it('stale bulletins are returned only as stale, failed sources do not make old data new', () => {
    const stale = mk('atisguru', 'CYUL ARR ATIS K 1800Z. LDG RWY 24R.', REF.toISOString());
    const s = selectArrivalBulletin([stale], { now: REF, staleMin: 75 });
    expect(s.reason).toMatch(/stale/);
    expect(s.selected?.broadcastTime).toBe('2026-11-29T18:00:00.000Z');
  });
  it('config signature changes only when runways change', () => {
    const a = mk('a', 'CYYZ ARR ATIS K 0030Z. LDG RWY 05 AND 06L.', REF.toISOString());
    const b = mk('a', 'CYYZ ARR ATIS L 0100Z. LDG RWY 06L AND 05.', REF.toISOString());
    const c = mk('a', 'CYYZ ARR ATIS M 0130Z. LDG RWY 23 AND 24R.', REF.toISOString());
    expect(configSignature(a)).toBe(configSignature(b));
    expect(configSignature(a)).not.toBe(configSignature(c));
  });
});

describe('Wind components', () => {
  it('crosswind side, headwind, gusts', () => {
    const c = components(270, 20, 240);
    expect(c).toEqual({ head: 17.3, cross: 10, side: 'R' });
    const r = runwayWind({ dir: 270, speed: 20, gust: 30, variable: false, calm: false }, '24', 240);
    expect(r.gust).toEqual({ head: 26, cross: 15, side: 'R' });
    expect(components(210, 20, 240).side).toBe('L');
  });
  it('true/magnetic consistency: same components when both are referenced the same way', () => {
    const v = -13.5; // CYUL variation (west)
    const t = components(300, 18, 222.6);
    const m = components(300 - v, 18, 222.6 - v);
    expect(m).toEqual(t);
  });
  it('tailwind indication', () => {
    const r = runwayWind({ dir: 240, speed: 10, gust: null, variable: false, calm: false }, '06', 60);
    expect(r.sustained?.head).toBe(-10);
    expect(hasTailwind(r)).toBe(true);
  });
  it('variable, sector, calm and missing geometry stay explicit', () => {
    expect(runwayWind({ dir: null, speed: 4, gust: null, variable: true, calm: false }, '24', 240)).toMatchObject({ uncertainty: 'variable', sustained: null, worst: { cross: 4 } });
    const s = runwayWind({ dir: 240, speed: 12, gust: 22, variable: false, calm: false, varFrom: 210, varTo: 300 }, '24', 240);
    expect(s.uncertainty).toBe('sector');
    expect(s.worst!.cross).toBeCloseTo(10.4, 1); // at 300°: 12·sin60
    expect(s.worst!.crossGust).toBeCloseTo(19.1, 1);
    expect(runwayWind({ dir: null, speed: 0, gust: null, variable: false, calm: true }, '24', 240).uncertainty).toBe('calm');
    expect(runwayWind({ dir: 240, speed: 10, gust: null, variable: false, calm: false }, '24', null).uncertainty).toBe('no-geometry');
  });
});

describe('Time zones and midnight crossings', () => {
  it('UTC vs airport local (EST, NST half-hour, MST)', () => {
    const t = '2026-11-30T03:30:00Z';
    expect(shortTime(t, 'utc', 'UTC')).toBe('0330Z');
    expect(shortTime(t, 'local', 'America/Toronto')).toBe('22:30');
    expect(dayKey(t, 'local', 'America/Toronto')).toBe('2026-11-29');
    expect(shortTime(t, 'local', 'America/St_Johns')).toBe('00:00');
    expect(dayKey(t, 'local', 'America/St_Johns')).toBe('2026-11-30');
    // Alberta and B.C. stayed on daylight time after 2026-11-01 (permanent ABT / PT)
    expect(tzOffsetMin(t, 'America/Edmonton')).toBe(-360);
    expect(tzOffsetMin(t, 'America/Vancouver')).toBe(-420);
    expect(tzOffsetMin(t, 'America/Halifax')).toBe(-240);
  });
  it('DST rules per zone (2026-03-08 spring forward; Regina has no DST)', () => {
    expect(tzOffsetMin('2026-03-08T06:30:00Z', 'America/Toronto')).toBe(-300);
    expect(tzOffsetMin('2026-03-08T07:30:00Z', 'America/Toronto')).toBe(-240);
    expect(tzOffsetMin('2026-07-01T12:00:00Z', 'America/Regina')).toBe(-360);
  });
  it('local day start on a DST change day', () => {
    expect(startOfDay('2026-03-08T15:00:00Z', 'local', 'America/Toronto').toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(startOfDay('2026-11-30T03:30:00Z', 'utc', 'UTC').toISOString()).toBe('2026-11-30T00:00:00.000Z');
  });
  it('outdated device tz data: 2026 permanent daylight time is still applied (B.C., Alberta, Manitoba)', () => {
    __setRuntimePdstForTest(false); // pretend the runtime still applies standard time after 2026-11-01
    try {
      expect(shortTime('2026-12-15T12:00:00Z', 'local', 'America/Vancouver')).toBe('05:00');
      expect(shortTime('2026-12-15T12:00:00Z', 'local', 'America/Edmonton')).toBe('06:00');
      expect(shortTime('2026-12-15T12:00:00Z', 'local', 'America/Winnipeg')).toBe('07:00');
      expect(tzAbbrev('2026-12-15T12:00:00Z', 'America/Edmonton')).toBe('ABT');
      expect(shortTime('2026-12-15T12:00:00Z', 'local', 'America/Toronto')).toBe('07:00'); // Ontario unchanged (EST)
      expect(shortTime('2026-07-15T12:00:00Z', 'local', 'America/Vancouver')).toBe('05:00'); // before Nov 1: runtime rules
    } finally { __setRuntimePdstForTest(null); }
  });
  it('age labels', () => {
    expect(ageLabel(23)).toBe('23m');
    expect(ageLabel(125)).toBe('2h05');
  });
});

describe('Plain-language weather and NOTAM subjects', () => {
  it('describes weather groups grammatically in EN/FR', () => {
    expect(describeWx('-SHRA')).toBe('light rain showers');
    expect(describeWx('-SHRA', 'fr')).toBe('averses de pluie faible');
    expect(describeWx('FZRA')).toBe('freezing rain');
    expect(describeWx('FZRA', 'fr')).toBe('pluie verglaçante');
    expect(describeWx('BLSN', 'fr')).toBe('poudrerie élevée');
    expect(describeWx('+TSRA')).toBe('heavy thunderstorm with rain');
    expect(describeWx('BCFG')).toBe('fog patches');
  });
  it('navaid NOTAMs get the navaid as subject', () => {
    expect(classify('ICAS', 'ILS RWY 23 U/S.')).toEqual({ category: 'NAV', subjects: ['ILS 23'] });
  });
});

// Audit set: real ARINC Web D-ATIS arrival bulletins for all 11 default airports, captured 2026-11-30 ~0200Z
// (wording of header and runway/approach statements as delivered; weather groups omitted where not returned).
const AUDIT: Array<{ id: string; text: string; letter: string; arr: string[]; dep: string[]; qual?: Record<string, string[]> }> = [
  { id: 'CYUL', letter: 'U', text: 'CYUL ARR ATIS U\n0200Z\nAPCH PRI ILS RWY 24R, AND SRY ILS RWY 24L.\nLDG RWY IFR 24R AND 24L AND VFR 24L.\nDEP RWY IFR 24L AND 24R AND VFR 24L.', arr: ['24R', '24L'], dep: ['24L', '24R'], qual: { '24R': ['IFR'], '24L': ['IFR', 'VFR'] } },
  { id: 'CYYZ', letter: 'E', text: 'CYYZ ARR ATIS E\n0224Z A2963 APCH PRI ILS RWY 06R, AND SRY ILS RWY 05, SIMUL PRLL APCH IN EFCT.\nLDG RWY 06R AND 05 DEP RWY 05.\nHIGH INTST RWY OPS INPR, ALL ARRG AND DEPARTING ACFT SHUD PLAN MNM RWY OCCUPANCY TIME.', arr: ['06R', '05'], dep: ['05'] },
  { id: 'CYYC', letter: 'H', text: 'CYYC ARR ATIS H\n0200Z\nAPCH RNAV Z OR Y OR VISL RWY 35L, SIMUL PRLL RWY OPS IN USE.\nINFORM ARRL OF REQ APCH ON INITIAL CTC.\nLDG RWY 35L DEP RWY 35R.', arr: ['35L'], dep: ['35R'] },
  { id: 'CYVR', letter: 'K', text: 'CYVR ARR ATIS K\n0200Z\nAPCH RNAV Z OR Y OR X OR ILS OR VISL RWY 26R, INFORM ARRL OF REQ APCH ON INITIAL CTC.\nAND RNAV Z OR Y OR ILS OR VISL RWY 26L.\nLDG RWY 26R PRI AND 26L SRY DEP RWY 26L.', arr: ['26R', '26L'], dep: ['26L'], qual: { '26R': ['PRI'], '26L': ['SRY'] } },
  { id: 'CYYT', letter: 'X', text: 'CYYT ARR ATIS X\n0200Z\nAPCH RNAV Z OR ILS RWY 10, INFORM CYQX CNTR ON FREQ 133.15 OF REQ APCH ON INITIAL CTC.\nLDG RWY 10 DEP RWY 34.', arr: ['10'], dep: ['34'] },
  { id: 'CYQM', letter: 'Y', text: 'CYQM ARR ATIS Y\n0200Z 02/01 A3005 APCH RNAV Z OR Y RWY 24, AND RNAV Z OR Y OR ILS RWY 29, INFORM CYQM CNTR ON FREQ 124.4 OF REQ APCH ON INITIAL CTC.\nLDG AND DEP RWY 24 AND 29.', arr: ['24', '29'], dep: ['24', '29'] },
  { id: 'CYHZ', letter: 'O', text: 'CYHZ ARR ATIS O\n0200Z\nRNAV Z OR Y OR ILS RWY 23, INFORM ARRL OF REQ APCH ON INITIAL CTC.\nLDG AND DEP RWY 23.', arr: ['23'], dep: ['23'] },
  { id: 'CYOW', letter: 'W', text: 'CYOW ARR ATIS W\n0200Z OVC080 05/04 A2978 APCH RNAV Z OR Y OR ILS RWY 07, INFORM ARRL OF REQ APCH ON INITIAL CTC.\nLDG AND DEP RWY 07.', arr: ['07'], dep: ['07'] },
  { id: 'CYWG', letter: 'V', text: 'CYWG ARR ATIS V\n0200Z\nAPCH RNAV Z OR Y OR ILS RWY 31, INFORM ARRL OF REQ APCH ON INITIAL CTC.\nLDG AND DEP RWY 31.\nINFORM CYWG ATC INFO V.', arr: ['31'], dep: ['31'] },
  { id: 'CYEG', letter: 'D', text: 'CYEG ARR ATIS D\n0200Z\nAPCH RNAV Z OR Y RWYS 02 AND 30.\nLDG AND DEP RWY 02 AND 30.', arr: ['02', '30'], dep: ['02', '30'] },
  { id: 'CYLW', letter: 'U', text: 'CYLW ARR ATIS U\n0201Z\nAPCH RNAV RWY 16.\nLDG AND DEP RWY 16.\nDUE TO REDUCED SYS CAPACITY, ACFT MAY EXPERIENCE RSTRNS AND OR DLA.', arr: ['16'], dep: ['16'] },
];

describe('Audit: real ARINC bulletins for all 11 default airports (2026-11-30)', () => {
  const ref = new Date('2026-11-30T02:30:00Z');
  for (const a of AUDIT) {
    it(`${a.id} ${a.letter}: arrivals ${a.arr.join('/')} departures ${a.dep.join('/')}`, () => {
      const b = parseAtis(a.text, { station: a.id, source: 'arinc', ref });
      expect(b.headerStation).toBe(a.id);
      expect(b.stationMismatch).toBe(false);
      expect(b.kind).toBe('ARR');
      expect(b.letter).toBe(a.letter);
      expect(b.arrInferred).toBe(false);
      expect(arrivalRunways(b)).toEqual(a.arr);
      expect(departureRunways(b)).toEqual(a.dep);
      if (a.qual) expect(b.qualifiers).toEqual(a.qual);
      expect(b.cat23.reported).toBe(false);
    });
  }
  it('a bulletin whose header names another airport is never shown (CYYC text requested as CYVR)', () => {
    const wrong = parseAtis(AUDIT.find(a => a.id === 'CYYC')!.text, { station: 'CYVR', source: 'arinc', ref });
    expect(wrong.stationMismatch).toBe(true);
    const s = selectArrivalBulletin([wrong], { now: ref, staleMin: 75 });
    expect(s.selected).toBeNull();
    expect(s.considered[0].why).toMatch(/CYYC/);
  });
});
