import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { handleOcr, _resetAssess } from '../server/handlers';
import { sessionToken } from '../server/http';
import { _resetAILedger, budgetStatus, setBudget } from '../server/aiLedger';
import { reservationUSD, costUSD } from '../server/ai';
import type { AIRequest } from '../server/aiTransport';

const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const input={mediaType:'image/png',image};
const session='local-only';
const auth=async()=>({'cookie':'vigie_session='+await sessionToken(session)});
const send=async(what:string,request:unknown,provider?:string,headers:Record<string,string>={})=>
  handleOcr(new Request('https://vigieaero.ca/api/ocr'+(what?'?what='+what:''),{
    method:'POST',headers:{...await auth(),'content-type':'application/json',...(provider?{'x-vigie-ai':provider}:{}), ...headers},
    body:JSON.stringify(request)}));
const status=async()=>handleOcr(new Request('https://vigieaero.ca/api/ocr?what=ai-status',{headers:await auth()}));
const budget=async(day:number,month:number)=>send('ai-limits',{dailyUSD:day,monthlyUSD:month},undefined,{'x-vigie-settings':'1'});
const answer=(text:string)=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}],
  usage:{input_tokens:1000,output_tokens:100}});
beforeEach(()=>{
  _resetAILedger(); _resetAssess();
  vi.stubEnv('VIGIE_PASSCODE',session);
  vi.stubEnv('OPENAI_API_KEY','mock-openai');
  vi.stubEnv('ANTHROPIC_API_KEY','mock-anthropic');
  vi.stubGlobal('fetch',vi.fn());
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it('shows only status to authenticated users and prevents invalid, unprotected or cross-site edits',async()=>{
  expect((await handleOcr(new Request('https://vigieaero.ca/api/ocr?what=ai-status'))).status).toBe(401);
  const res=await status();
  expect(res.headers.get('cache-control')).toContain('no-store');
  const data=await res.json();
  expect(data).toMatchObject({providers:{openai:{configured:true},claude:{configured:true}},
    budget:{available:true,dailyUSD:2,monthlyUSD:10,dayCalls:0}});
  expect(JSON.stringify(data)).not.toContain('mock-');
  expect((await send('ai-limits',{dailyUSD:1,monthlyUSD:2})).status).toBe(403);
  expect((await send('ai-limits',{dailyUSD:1,monthlyUSD:2},undefined,
    {'x-vigie-settings':'1','sec-fetch-site':'cross-site'})).status).toBe(403);
  expect((await budget(100,25)).status).toBe(400);
  expect((await budget(0.5,5)).status).toBe(200);
  expect((await (await status()).json()).budget.dailyUSD).toBe(0.5);
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await status()).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});
it('pins OpenAI text and image calls and reconciles receipt amounts',async()=>{
  const run=vi.mocked(fetch);
  run.mockResolvedValueOnce(Response.json(answer('ACID\tDLY\nTEST\t21')))
    .mockResolvedValueOnce(Response.json(answer(JSON.stringify({plans:[{plan:'Alpha',aar:42}]}))))
    .mockResolvedValueOnce(Response.json(answer(JSON.stringify({items:[{station:'CYUL',kind:'runway',text:'AAR 32',quote:'CYUL AAR 32',significant:false}]}))));
  const a=await send('',input);
  expect(await a.json()).toMatchObject({text:'ACID\tDLY\nTEST\t21',complete:true,model:'gpt-5.4-mini'});
  expect((await (await send('cpt',input,'openai')).json()).rows[0].aar).toBe('42');
  expect((await (await send('webinar',{source:'CYUL AAR 32',log:'excluded stuff'},'openai')).json()).body).toBe('CYUL:\n• AAR32');
  for(const [url,init] of run.mock.calls){
    expect(url).toBe('https://api.openai.com/v1/responses');
    const headers=new Headers(init!.headers);
    expect(headers.get('authorization')).toBe('Bearer mock-openai');
    expect(headers.has('x-api-key')).toBe(false);
    expect(String(init!.body)).not.toMatch(/excluded stuff|mock-/);
    expect(JSON.parse(String(init!.body)).store).toBe(false);
  }
  expect(JSON.parse(String(run.mock.calls[1][1]?.body)).input[0].content[0].image_url).toBe('data:image/png;base64,'+image);
  const ledger=await budgetStatus();
  expect(ledger.dayCalls).toBe(3);
  expect(ledger.monthUsedUSD).toBeCloseTo(0.0036,6);
});
it('answers follow-up questions through Responses and sends only the scoped context',async()=>{
  const response=answer('Verify with NTMU.');
  vi.mocked(fetch).mockResolvedValueOnce(new Response('data: '+JSON.stringify({type:'response.completed',response})+'\n\n'));
  const r=await send('briefing',{scope:'national',lang:'en',context:'Test CAP',privateLog:'never send',
    inquiry:{question:'Can you clarify?',history:[],demo:true}},'openai');
  expect((await r.json()).answer).toBe('Verify with NTMU.');
  const payload=String(vi.mocked(fetch).mock.calls[0][1]?.body);
  expect(payload).toContain('Test CAP');expect(payload).not.toContain('never send');
  expect((await budgetStatus()).dayUsedUSD).toBeCloseTo(0.0012,6);
});
it('blocks unsupported targets, old clients, unprotected deployments and unavailable production ledgers',async()=>{
  expect((await send('',input,'thirdparty')).status).toBe(400);
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('BLOB_STORE_ID',''); vi.stubEnv('BLOB_READ_WRITE_TOKEN','');
  expect((await send('',input)).status).toBe(409);
  expect((await send('',input,'claude')).status).toBe(503);
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await send('',input,'openai')).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});
it('never silently switches to Claude or retries a failed OpenAI request',async()=>{
  vi.stubEnv('OPENAI_API_KEY','');
  expect((await send('',input,'openai')).status).toBe(501);
  expect((await budgetStatus()).dayCalls).toBe(0);
  vi.stubEnv('OPENAI_API_KEY','mock-openai');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({error:{message:'sensitive error'}},{status:401}));
  const failed=await send('',input,'openai');
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain('sensitive error');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await budgetStatus()).dayUsedUSD).toBeGreaterThan(0);
});
it('blocks both providers when paused or the reservation exceeds the shared amount',async()=>{
  await setBudget(0,4);
  expect((await send('webinar',{source:'CYUL AAR 32'},'claude')).status).toBe(402);
  expect((await send('cpt',input,'openai')).status).toBe(402);
  await setBudget(1,0.01);
  expect((await send('',input,'openai')).status).toBe(402);
  expect(fetch).not.toHaveBeenCalled();
});
it('charges each continuation and stops before a second call can overrun the limit',async()=>{
  await setBudget(0.13,5);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({...answer('Header\nRow\nIncomplete'),status:'incomplete',
    incomplete_details:{reason:'max_output_tokens'},usage:{input_tokens:1000,output_tokens:16000}}));
  expect((await send('',input,'openai')).status).toBe(402);
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('recognizes the production Fable 5.2 overrides and prices Claude without an OpenAI key',async()=>{
  vi.stubEnv('OPENAI_API_KEY','');
  vi.stubEnv('ANTHROPIC_WXDISC_MODEL','claude-fable-5-2');
  vi.stubEnv('ANTHROPIC_ASSESS_MODEL','claude-fable-5-2');
  const {providers}=await (await status()).json();
  expect(providers).toMatchObject({openai:{configured:false},claude:{configured:true,model:'claude-fable-5-2'}});
  const req:AIRequest={provider:'claude',model:providers.claude.model,key:'mock',system:'',user:'',maxTokens:1000};
  expect(reservationUSD(req)).toBeCloseTo(.05024,6);
  expect(costUSD(req,{input:1000,cacheWrite:1000,cacheRead:1000,output:1000})).toBeCloseTo(.0582,6);
  vi.stubEnv('ANTHROPIC_WXDISC_MODEL','unpriced');
  expect((await (await status()).json()).providers.claude.configured).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
it('bounds images, cache writes and output and refuses unpriced models',()=>{
  const req:AIRequest={provider:'claude',model:'claude-opus-5-5',key:'mock',system:'test',user:[{type:'image'}],maxTokens:4096};
  expect(reservationUSD(req)).toBeGreaterThan(0.15);
  expect(costUSD(req,{input:1000,cacheWrite:1000,cacheRead:1000,output:1000})).toBeCloseTo(.0292,6);
  expect(()=>reservationUSD({...req,model:'unpriced'})).toThrow();
});
