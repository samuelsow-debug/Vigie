import { expect, it } from 'vitest';
import { parseNotam, airportRestriction } from '../shared/notam';
import { restrictionTag } from '../src/restriction';

const notice = (end: string, text = 'AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN 213FT') =>
  parseNotam(`(E7441/26 NOTAMR E5618/26
Q) CZUL/QFALT/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2611261433 C) ${end}
E) ${text})`, { queriedFor: 'CYUL', source: 'test' })!;

it('links the exact wingspan restriction to its original notice in both languages', () => {
  const n = notice('2702261000');
  expect(airportRestriction(n)).toBe('partial');
  expect(restrictionTag(n)).toEqual({ code: 'ADRESTR', level: 'info', notamId: 'E7441/26',
    detail: 'Wingspan limit · 213 ft', detailFr: 'Envergure maximale · 213 pi' });
});
it('keeps exceptions and original units', () => {
  const text = 'AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN 65M EXC PPR';
  expect(restrictionTag(notice('PERM', text)).detail).toBe(text);
  expect(restrictionTag(notice('PERM', text.replace('65M EXC PPR', '64.5M'))).detailFr).toBe('Envergure maximale · 64,5 m');
});
it.each([['2612031432','warn'], ['2612031433','info'], ['PERM','info']])('classifies original validity through %s', (end, expected) => {
  expect(restrictionTag(notice(end)).level).toBe(expected);
});
