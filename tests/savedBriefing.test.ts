import {it,expect} from 'vitest';
import {slot,decodeSnapshot,windowText,signature} from '../src/savedBriefing';
const from=Date.parse('2026-12-24T23:00Z');
const b={from,to:from+6*3600000,at:new Date(from).toISOString(),text:'Forecast',model:'test',provider:'openai',sources:[],done:true,sig:'a'};
it('keeps accounts, airports, demo and report types separate',()=>{
  expect(new Set([slot('a',false,'wx','CYYZ'),slot('b',false,'wx','CYYZ'),slot('a',true,'wx','CYYZ'),slot('a',false,'capacity','CYYZ'),slot('a',false,'wx','CYUL')]).size).toBe(5);
});
it('preserves the generation window across midnight, without expiry',()=>{
  const saved=decodeSnapshot(JSON.stringify(b))!;
  expect(saved).toEqual(b);
  expect(windowText(saved)).toBe('2026-12-24 23:00Z – 2026-12-25 05:00Z');
  expect(signature(['AAR48'])).not.toEqual(signature(['AAR56']));
});
it('rejects incomplete or damaged records',()=>{
  for(const data of [null,'{',...[{done:false},{text:''},{at:'bad'},{to:from},{sources:[null]}].map(x=>JSON.stringify({...b,...x}))])
    expect(decodeSnapshot(data)).toBeNull();
});
