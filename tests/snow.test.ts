import { expect, it } from 'vitest';
import { hour, readPoint } from '../shared/modelForecast';
import { accumulation, snowBand, snowfall, winterImpacts } from '../shared/snow';

const snow = {at:0,types:[5],rate:1.51};
const series = Array.from({length:25},(_,i)=>({...snow,rate:1,at:i*hour}));

it('estimates snow using phase then temperature and labels rate bands',()=>{
  expect(snowfall(snow)?.cm).toBeCloseTo(1.51);
  expect(snowfall({...snow,tempC:-12})?.cm).toBeCloseTo(2.265);
  expect(snowfall({...snow,tempC:1})?.ratio).toBe(5);
  expect(snowfall({...snow,tempC:-12,types:[6]})?.ratio).toBe(5);
  expect([0.99,1,2].map(snowBand)).toEqual(['low','medium','high']);
});
it('requires matching location, valid time and temperature units',()=>{
  const header='time,station,latitude,longitude,';
  const row='\n1970-01-01T00:00Z,YOW,45,-75,';
  const csv=header+'Precipitation_rate_surface[unit="kg.m-2.s-1"],Categorical_Snow_surface'+row+'0.001,1';
  const t=header+'Temperature_height_above_ground[unit="K"]'+row+'263.15';
  const temp=(data:string)=>readPoint(csv,'rap',0,45,-75,undefined,data)[0].tempC;
  expect(temp(t)).toBe(-10);
  for(const key of ['-75','00:00','K']) expect(temp(t.replace(key,'X'))).toBeUndefined();
});
it('integrates complete windows crossing midnight without treating gaps as dry',()=>{
  for(const h of [3,6,12,24]) expect(accumulation(series,'rdps',0,h)).toBe(h);
  expect(accumulation(series,'rap',hour,24)).toBeNull();
  expect(accumulation(series.filter(s=>s.at!==hour),'rdps',0,3)).toBeNull();
  expect(accumulation([series[0],{...series[3],rate:3}],'gfs',0,3)).toBe(6);
  expect(accumulation([{...snow,rate:10},...series.slice(1)],'hrrr',0,3)).toBe(3);
});
it('keeps uncertain fractions out of totals and flags potential icing independently',()=>{
  for(const types of [[],[1,5],[7],[4]]) expect(accumulation([{...snow,types},...series.slice(1)],'rap',0,3)).toBeNull();
  expect(winterImpacts([{...snow,types:[6]},{...snow,types:[3]}])).toMatchObject({ice:true,wet:true,snow:true});
  expect(winterImpacts([{...snow,rate:0}]).snow).toBe(false);
});
