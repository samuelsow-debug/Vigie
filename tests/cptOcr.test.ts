import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleOcr } from '../server/handlers';
import { sessionToken } from '../server/http';
import { blankRow, checkSheet } from '../src/cpt';

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const input = { mediaType:'image/png', image };
const card = { date:'2026-11-30',plan:'First',mode:'Test',fromZ:'0600',untilZ:'0715',aar:'42.0',dep:'36',arrRwy:'06L/05' };
const read = async (body:unknown=input, auth=true) => handleOcr(new Request('https://example.test/api/ocr?what=cpt',{
  method:'POST',headers:{'x-vigie-ai':'claude','content-type':'application/json',cookie:auth?'vigie_session='+await sessionToken('mock'):''},
  body:JSON.stringify(body)
}));
const transcribe = (data:unknown,stop_reason='end_turn')=>vi.fn(async (_url:string,_init:RequestInit)=>
  Response.json({stop_reason,content:[{type:'text',text:JSON.stringify(data)}]}));

beforeEach(()=>{
  vi.stubEnv('VIGIE_PASSCODE','mock');
  vi.stubEnv('ANTHROPIC_API_KEY','mock-image-key');
  vi.stubGlobal('fetch',vi.fn());
});
afterEach(()=>{ vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('requires a protected session and a bounded matching image, before any OCR call',async()=>{
  expect((await read(input,false)).status).toBe(401);
  expect((await read({ ...input,mediaType:'image/jpeg'})).status).toBe(400);
  expect((await read({ ...input,mediaType:'image/svg+xml'})).status).toBe(400);
  expect((await read({ ...input,image:'aaa?'})).status).toBe(400);
  expect((await read({ ...input,image:'a'.repeat(4_000_000)})).status).toBe(413);
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await read()).status).toBe(501);
  vi.stubEnv('ANTHROPIC_API_KEY','');
  expect((await read()).status).toBe(501);
  expect(fetch).not.toHaveBeenCalled();
});

it('extracts only editable fields, preserves zeros, gaps and times, never claims a review',async()=>{
  const second = {...card,plan:'Second',fromZ:'0800',untilZ:'0900',aar:0,dep:33,reviewed:true};
  const upstream = transcribe({airport:'',timeBasis:'',plans:[card,second],reviewed:123});
  vi.stubGlobal('fetch',upstream);
  const res = await read({...input,notes:'private-text'});
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  const draft = await res.json();
  expect(draft).toEqual({airport:'',timeBasis:'',date:card.date,rows:[
    {...blankRow(),plan:'First',mode:'Test',fromZ:'0600',untilZ:'0715',aar:'42.0',dep:'36',arrRwy:'06L/05'},
    {...blankRow(),plan:'Second',mode:'Test',fromZ:'0800',untilZ:'0900',aar:'0',dep:'33',arrRwy:'06L/05'}]});
  const check = checkSheet(draft,en=>en);
  expect(check.error).toBe('');
  expect(check.windows).toHaveLength(3);
  expect(check.windows[1].row).toBeUndefined();
  const raw = String(upstream.mock.calls[0][1].body);
  expect(raw).not.toContain('private-text');
  expect(JSON.parse(raw).messages[0].content[0].source.data).toBe(image);
});

it('keeps ambiguous fields blank until corrected',async()=>{
  vi.stubGlobal('fetch',transcribe({airport:'CYVR',timeBasis:'UTC',plans:[{...card,dep:null}]}));
  const draft = await (await read()).json();
  expect(draft.airport).toBe('CYVR');
  expect(draft.rows[0].dep).toBe('');
  expect(checkSheet(draft,en=>en).windows).toHaveLength(0);
});

it('rejects truncated, mixed-date, unsafe and explicitly local plans',async()=>{
  for(const [data,reason] of [
    [{plans:[card]},'max_tokens'],
    [{plans:[card,{...card,date:'2026-12-01'}]},'end_turn'],
    [{plans:[{...card,plan:'=123'}]},'end_turn'],
    [{plans:[card],timeBasis:'local'},'end_turn'],
  ] as const) {
    vi.stubGlobal('fetch',transcribe(data,reason));
    expect((await read()).status).toBe(422);
  }
});

it('keeps provider error details private',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response('private-details',{status:500})));
  const res = await read();
  expect(res.status).toBe(502);
  expect(await res.text()).not.toContain('private-details');
});
