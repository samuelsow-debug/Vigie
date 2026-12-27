import { expect, it } from 'vitest';
import { nearestChart, parseFronts } from '../shared/fronts';
import { hour } from '../shared/modelForecast';

const charts=parseFronts(`
SURFACE PROG VALID 202612311800Z
HIGHS 1019 5701010
COLD 5160676 4950704 4730744
WARM 4101220 3501260
TROF 4000600 4200650
STNRY 4000600 missing 4200650
SURFACE PROG VALID 202701010000Z
OCFNT 4070677 4000664
STNRY 5211124 5281134
SURFACE PROG VALID invalid
WARM 5211124 5281134
`);
it('reads WPC coordinates and separates charts, rejecting incomplete fronts',()=>{
  expect(charts).toHaveLength(2);
  expect(charts[0].fronts).toEqual([
    {type:'COLD',points:[[51.6,-67.6],[49.5,-70.4],[47.3,-74.4]]},
    {type:'WARM',points:[[41,-122],[35,-126]]},
  ]);
  expect(charts[1].fronts.map(f=>f.type)).toEqual(['OCFNT','STNRY']);
});
it('shows only nearby published positions without extrapolating past the last chart',()=>{
  const start=Date.parse('2026-12-31T18:00Z');
  expect(nearestChart(charts,start-4*hour)).toBeUndefined();
  expect(nearestChart(charts,start+3*hour)).toBe(charts[0]);
  expect(nearestChart(charts,start+5*hour)).toBe(charts[1]);
  expect(nearestChart(charts,start+7*hour)).toBeUndefined();
  expect(nearestChart([],start)).toBeUndefined();
});
