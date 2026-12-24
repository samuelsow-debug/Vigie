import { describe, expect, it } from 'vitest';
import { windBand } from '../src/windScale';

describe('wind intensity in knots', () => {
  it('classifies every boundary and does not treat missing data as calm', () => {
    expect([0,1,2,9,10,19,20,29,30,85].map(v => windBand(v,'en')?.key))
      .toEqual(['calm','calm','light','light','moderate','moderate','strong','strong','very-strong','very-strong']);
    for (const v of [undefined,null,-1,NaN,Infinity]) expect(windBand(v,'en')).toBeNull();
  });
  it('explains speed and gust separately in the selected language', () => {
    expect(windBand(15,'en')?.title).toBe('Sustained wind 15 kt · Moderate (10–19 kt)');
    expect(windBand(25,'en',true)?.title).toBe('Gust 25 kt · Strong (20–29 kt)');
    expect(windBand(30,'fr',true)?.title).toContain('Rafale 30 kt · Très fort (≥30 kt)');
  });
});
