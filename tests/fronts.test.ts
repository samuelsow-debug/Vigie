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

import { colors, frontSymbols, triangle, semicircle } from '../src/views/frontSymbols';

it('points triangles and semicircles to the left of the ordered WPC line',()=>{
  const points=[{x:0,y:10},{x:0,y:10},{x:72,y:10},{x:72,y:82}];
  for (const type of ['COLD','WARM'] as const) {
    const {marks}=frontSymbols(type,points,100,100);
    expect(marks.map(m=>m.angle)).toEqual([0,0,90,90]);
    expect(marks.every(m=>m.path===(type==='COLD'?triangle:semicircle))).toBe(true);
  }
});
it('alternates stationary sides and colours, keeping occluded symbols purple on one side',()=>{
  const points=[{x:-28,y:10},{x:84,y:10}];
  const stationary=frontSymbols('STNRY',points,100,100);
  expect(stationary.step).toBe(28);
  expect(stationary.marks.map(m=>[m.angle,m.color,m.path])).toEqual([
    [0,colors.COLD,triangle],[180,colors.WARM,semicircle],
    [0,colors.COLD,triangle],[180,colors.WARM,semicircle],
  ]);
  const {marks}=frontSymbols('OCFNT',points,100,100);
  expect(marks.every(m=>m.angle===0 && m.color===colors.OCFNT)).toBe(true);
  expect(marks.map(m=>m.path)).toEqual([triangle,semicircle,triangle,semicircle]);
});
