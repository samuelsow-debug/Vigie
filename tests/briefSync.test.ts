import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { briefSync } from '../server/briefSync';

const files = vi.hoisted(()=>new Map<string,Buffer>());
vi.mock('../server/http',async (importOriginal)=>{
  const http=await importOriginal<typeof import('../server/http')>();
  return {...http,visitor:async(req:Request)=>{
    const name=req.headers.get('test-name');
    return !name ? null : {user:name==='shared'?null:{name,id:'id-'+name}};
  }};
});
vi.mock('@vercel/blob',()=>({
  get:async(path:string)=>{
    const b=files.get(path);
    return !b?null:{stream:b,statusCode:200,blob:{size:b.length,etag:b.toString('hex')}};
  },
  put:async(path:string,b:Buffer,opt:{ifMatch?:string;access:string;allowOverwrite?:boolean})=>{
    expect(opt.access).toBe('private');
    if(files.has(path) ? opt.ifMatch!==files.get(path)?.toString('hex') : opt.allowOverwrite!==false)
      throw Error('Concurrent change');
    files.set(path,b);
  }
}));
beforeEach(()=>{
  files.clear();
  vi.stubEnv('VIGIE_PASSCODE','test');
  vi.stubEnv('VIGIE_DATA_KEY',Buffer.alloc(32,1).toString('base64'));
  vi.stubEnv('VERCEL_ENV','production');
});
afterEach(()=>vi.unstubAllEnvs());
const origin='https://vigie.test';
const request=(data:object={},name='sam')=>briefSync(new Request(origin+'/api/wx?what=saved-briefing',{
  method:'POST',headers:{origin,'content-type':'application/json','test-name':name},
  body:JSON.stringify({action:'read',owner:'user:'+name,kind:'wx',icao:'CYYZ',...data})
}));
const value={done:true,from:100,to:200,at:'2026-12-24T12:00Z',text:'private forecast',sig:'a',provider:'openai',model:'test',sources:[]};
const write={action:'write',base:0,operation:crypto.randomUUID(),value};
it('isolates users, airports and briefing types and never stores plaintext',async()=>{
  expect((await request(write)).status).toBe(200);
  expect([...files.values()][0].includes(value.text)).toBe(false);
  expect((await (await request()).json()).value).toEqual(value);
  for(const r of [await request({},'other'),await request({icao:'CYVR'}),await request({kind:'capacity'})])
    expect((await r.json()).value).toBeNull();
});
it('rejects unsigned, shared, wrong account and incomplete writes',async()=>{
  expect((await request(write,'')).status).toBe(401);
  expect((await request(write,'shared')).status).toBe(403);
  expect((await request({...write,owner:'user:different'})).status).toBe(403);
  expect((await request({...write,value:{...value,done:false}})).status).toBe(400);
  expect(files.size).toBe(0);
});
it('retries safely and never resurrects a cleared briefing',async()=>{
  await request(write);
  expect((await (await request(write)).json()).revision).toBe(1);
  const clear={...write,operation:crypto.randomUUID(),value:null,base:1};
  expect((await (await request(clear)).json()).revision).toBe(2);
  expect((await request(write)).status).toBe(409);
  expect((await (await request()).json()).value).toBeNull();
});
it('honours concurrent writes to the same slot',async()=>{
  const results=await Promise.all([request(write),request({...write,operation:crypto.randomUUID(),value:null})]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
});
