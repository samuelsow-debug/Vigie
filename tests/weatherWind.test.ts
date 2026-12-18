import { describe, expect, it } from 'vitest';
import { getAirport, displayHeading } from '../src/airports';
import { weatherWind, roseEnd } from '../src/weatherWind';
import type { FieldReport, FieldWind } from '../shared/airfield';
import { runwayWind, DEFAULT_LIMITS } from '../shared/wind';
import { pickRunway } from '../shared/rwyPick';

const now = Date.parse('2026-12-18T00:26:00Z');
const ap = getAirport('CYUL')!;
const m = { time: '2026-12-18T00:00:00Z', wind: {dir:130,speed:5,gust:null,variable:false,calm:false} };
const sensor: FieldWind = {station:'CYUL',runways:['24R','24L'],observedAt:'2026-12-18T00:25:00Z',reference:'M',from:140,speedKt:8,gustKt:null};
const report = (w: Partial<FieldWind> = {}): FieldReport => ({ icao:'CYUL', winds:[{...sensor,...w}],rvr:[],aids:[] });

describe('Airport weather observations', () => {
  it('reproduces the CYUL observation without double variation or a changed METAR', () => {
    const { atEnd } = weatherWind(ap,report(),now,m);
    const o = atEnd('24R');
    expect(o).toMatchObject({source:'AeroView',at:sensor.observedAt,wind:{speed:8}});
    expect(displayHeading(o.wind!.dir!,ap,true)).toBe(140);
    expect(Math.round(runwayWind(o.wind,'24R',ap.runways.flatMap(r=>r.ends).find(e=>e.id==='24R')!.hdgTrue).sustained!.cross)).toBe(8);
    expect(atEnd('06L').wind).toBe(m.wind);
    expect(m.wind.speed).toBe(5);
  });
  it('uses the sensor through 4:59, even across a newer METAR, then falls back independently', () => {
    const fresh = {...m,time:'2026-12-18T00:25:30Z'};
    const one = weatherWind(ap,report(), now + 239999, fresh);
    expect(one.atEnd('24R').source).toBe('AeroView');
    expect(weatherWind(ap,report(), now + 240000, fresh).atEnd('24R').wind).toBe(m.wind);
    expect(weatherWind(ap,report({observedAt:'2026-12-18T00:27:00Z'}),now,fresh).hasSensors).toBe(false);
    expect(weatherWind(ap,report({reference:'unknown'}),now,fresh).hasSensors).toBe(false);
    expect(weatherWind(ap,null,now,m).atEnd('24R').source).toBe('METAR');
    expect(weatherWind(getAirport('CYYZ'),report(),now,m).hasSensors).toBe(false);
  });
  it('preserves calm and variable winds, gusts and missing observations',()=>{
    expect(weatherWind(ap,report({speedKt:0}),now,m).atEnd('24R').wind?.calm).toBe(true);
    const {atEnd}=weatherWind(ap,report({from:'VRB',gustKt:16}),now,null);
    expect(atEnd('24R').wind).toMatchObject({variable:true,dir:null,gust:16});
    expect(atEnd('06L').wind).toBeNull();
    expect(roseEnd(null,[],[],undefined,ap,atEnd)).toBe('24R');
    expect(roseEnd('06L',['24R'],['24R'],'24R',ap,atEnd)).toBe('06L');
  });
  it('calculates each runway from its own station and keeps the selected end independent',()=>{
    const a=getAirport('CYYZ')!;
    const field={...report(),icao:'CYYZ',winds:[
      {...sensor,runways:['05'],station:'North field',reference:'T' as const,from:140,gustKt:18},
      {...sensor,runways:['06R'],station:'South field',reference:'T' as const,from:50},
    ]};
    const {atEnd}=weatherWind(a,field,now,m);
    expect(roseEnd(null,['06R'],['05','06R'],'05',a,atEnd)).toBe('06R');
    expect(roseEnd('05',['06R'],['05','06R'],'05',a,atEnd)).toBe('05');
    expect(atEnd('5').station).toBe('North field');
    expect(atEnd('06R').station).toBe('South field');
    expect(atEnd('23').source).toBe('METAR');
    const pick=pickRunway(['05','06R'].map(id=>({id,hdgTrue:50,lengthFt:9000,cond:'dry' as const,condFrom:'default' as const,codes:'',closedBy:null,inUse:false})),id=>atEnd(id).wind,DEFAULT_LIMITS);
    expect(pick.best?.id).toBe('06R');
    expect(pick.options.find(o=>o.id==='05')?.cross).toBe(18);
  });
});
