import { describe, expect, it } from 'vitest';
import { allAirports, searchAirports } from '../src/airports';

describe('airport lookup for the monitoring list', () => {
  it.each([
    ['Sept-Iles', 'CYZV'], ['sept îles', 'CYZV'], ['St Johns', 'CYYT'], ['St. John’s', 'CYYT'],
    ['québec', 'CYQB'], ['  ottawa ', 'CYOW'], ['Montréal', 'CYUL'], ['montreal', 'CYUL'],
    ['YEL', 'CYEL'], ['lak', 'CYKD'], ['KES', 'CZEE'], ['  cyqb ', 'CYQB'],
  ])('puts the relevant match first for %s', (q, code) => {
    expect(searchAirports(q)[0]?.icao).toBe(code);
  });

  it('prioritizes every exact ICAO and unique IATA code', () => {
    const airports = allAirports();
    for (const a of airports) {
      expect(searchAirports(a.icao, 1)[0]).toBe(a);
      if (a.iata && airports.filter(b => b.iata === a.iata).length === 1) expect(searchAirports(a.iata, 1)[0]).toBe(a);
    }
  });
  it('keeps the list bounded and ignores an empty search', () => {
    expect(searchAirports('  -  ')).toEqual([]);
    expect(searchAirports('CY', 4)).toHaveLength(4);
    expect(searchAirports('Montreal')).toEqual(searchAirports('Montréal'));
  });
});
