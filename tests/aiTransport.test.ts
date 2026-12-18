// Synthetic provider fixtures only. No network access or live credentials.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkModel, completeAI, streamAI, type AIRequest } from '../server/aiTransport';

const request: AIRequest = {
  provider:'openai', key:'synthetic-test-key', model:'gpt-6.3-astra',
  system:'Use the selected report', user:'Forecast for CYUL', maxTokens:4096,
};
const claude: AIRequest = { ...request, provider:'claude', model:'claude-test', effort:'medium' };
const image = { type:'image', source:{ type:'base64', media_type:'image/png', data:'YWJj' } };
const question = { type:'text', text:'Read the visible rates' };
const usage = { input_tokens:150, input_tokens_details:{cached_tokens:120}, output_tokens:60, output_tokens_details:{reasoning_tokens:40} };
const output = (text:string) => [{type:'reasoning',summary:[{text:'hidden'}]},
  {type:'message',role:'assistant',content:[{type:'output_text',text}]}];
const completed = (text:string) => ({type:'response.completed',response:{status:'completed',usage,output:output(text)}});
const delta = (text:string) => ({type:'response.output_text.delta',delta:text});

function sse(...items: unknown[]) {
  const raw = items.map(obj=>'event: progress\r\ndata: '+JSON.stringify(obj)+'\r\n\r\n').join('');
  return new Response(raw.trimEnd());
}
function upstream(response:Response) {
  const mock=vi.fn(async (_url:string, _opts:RequestInit)=>response);
  vi.stubGlobal('fetch',mock);
  return mock;
}
async function read(response:Response, req=request) {
  const mock = upstream(response);
  const result = await streamAI(req);
  if (!result.ok) throw Error('Unexpected transport failure');
  const [done,body] = await Promise.all([result.done, new Response(result.stream).text()]);
  return {done,body,mock};
}
afterEach(()=>vi.unstubAllGlobals());

describe('provider selection and complete responses',()=>{
  it('sends only supported image and text blocks to Responses, requests no storage and returns only assistant output',async()=>{
    const mock=upstream(Response.json({status:'completed',output:output('AAR32'),usage}));
    const answer=await completeAI({...request,user:[image,{...question,metadata:'hidden'}]});
    expect(answer).toEqual({ok:true,text:'AAR32',stop:'end_turn',usage:{input:30,cacheRead:120,output:60}});
    const [url, init]=mock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer '+request.key);
    expect(new Headers(init.headers).has('x-api-key')).toBe(false);
    expect(JSON.parse(String(init.body))).toEqual({
      model:request.model,store:false,stream:false,instructions:request.system,max_output_tokens:4096,reasoning:{effort:'low'},
      service_tier:'default',prompt_cache_options:{mode:'explicit'},
      input:[{role:'user',content:[
        {type:'input_image',image_url:'data:image/png;base64,YWJj',detail:'high'},
        {type:'input_text',text:question.text},
      ]}],
    });
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('separates Astra reads and writes from ordinary input without charging reasoning twice',async()=>{
    upstream(Response.json({status:'completed',output:output('AAR32'),usage:{...usage,
      input_tokens_details:{cached_tokens:120,cache_write_tokens:20}}}));
    expect(await completeAI(request)).toMatchObject({usage:{input:10,output:60,cacheRead:120,cacheWrite:20}});
  });
  it('rejects unknown models and failed lookups without forwarding API details',async()=>{
    upstream(Response.json({object:'model',id:'unrelated'}));
    expect(await checkModel(request)).toBe('unavailable');
    for(const status of [401,403,404,429,500]){
      upstream(Response.json({error:'private'},{status}));
      expect(await checkModel(request)).toBe(status<429?'denied':'unavailable');
    }
    const mock=upstream(Response.json({type:'model',id:claude.model}));
    expect(await checkModel(claude)).toBe('verified');
    const [url,init]=mock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/models/'+claude.model);
    expect(new Headers(init.headers).get('x-api-key')).toBe(claude.key);
    expect(new Headers(init.headers).has('authorization')).toBe(false);
  });
  it('preserves the Claude one-shot image format and cache usage',async()=>{
    const mock = upstream(Response.json({stop_reason:'end_turn',content:[{type:'thinking',thinking:'hidden'},{type:'text',text:'AAR32'}],
      usage:{input_tokens:7,cache_read_input_tokens:41,cache_creation_input_tokens:5,output_tokens:17}}));
    const result = await completeAI({...claude,user:[image,question]});
    expect(result).toEqual({ok:true,text:'AAR32',stop:'end_turn',usage:{input:7,cacheRead:41,cacheWrite:5,output:17}});
    const [url,init]=mock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(new Headers(init.headers).get('x-api-key')).toBe(claude.key);
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    const data = JSON.parse(String(init.body));
    expect(data.system).toBe(claude.system);
    expect(data.messages).toEqual([{role:'user',content:[image,question]}]);
    expect(data.max_tokens).toBe(4096);
    expect(data.output_config).toBeUndefined();
  });
  it('preserves the truncation flag for FSM and rejects an unsupported or incomplete response',async()=>{
    upstream(Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:output('ABC\nD'),usage}));
    expect(await completeAI(request)).toMatchObject({ok:true,text:'ABC\nD',stop:'max_tokens',usage:{input:30,cacheRead:120,output:60}});
    for(const response of [{status:'failed',error:{message:'private'}},{status:'incomplete'}, {output:output('bad')}]) {
      upstream(Response.json(response));
      expect(await completeAI(request)).toEqual({ok:false,status:502,error:'AI request unavailable'});
    }
  });
  it('never treats a refusal or unsupported input block as completed text',async()=>{
    upstream(Response.json({status:'completed',output:[...output('partial'),{type:'message',content:[{type:'refusal',refusal:'sensitive'}]}]}));
    expect(await completeAI(request)).toMatchObject({ok:true,text:'',stop:'refusal'});
    const mock = upstream(Response.json({}));
    expect(await completeAI({...request,user:[{type:'image',source:{type:'url',url:'https://example.com'}}]}))
      .toMatchObject({ok:false,status:502});
    expect(mock).not.toHaveBeenCalled();
  });
  it('does not treat missing or malformed usage as zero cost',async()=>{
    for (const usage of [undefined,{}, {output_tokens:1}, {input_tokens:1,output_tokens:-4},
      {input_tokens:1,output_tokens:3,input_tokens_details:{cached_tokens:4}},
      {input_tokens:7,output_tokens:3,input_tokens_details:{cached_tokens:4,cache_write_tokens:4}}]) {
      upstream(Response.json({status:'completed',output:output('AAR32'),usage}));
      const answer=await completeAI(request);
      expect(answer.ok && answer.usage).toBeUndefined();
    }
  });
  it('keeps a valid receipt but does not mark an empty extraction as successful',async()=>{
    upstream(Response.json({status:'completed',output:output(''),usage}));
    expect(await completeAI(request)).toMatchObject({ok:true,stop:null,text:'',usage:{output:60}});
  });
  it.each([401,429,502,529])('sanitizes HTTP errors (%s) with no retry or provider fallback',async status=>{
    for(const run of [streamAI,completeAI]){
      const mock=upstream(Response.json({error:{message:'provider private detail '+request.key}},{status}));
      expect(await run(request)).toEqual(status===429
        ? {ok:false,status:429,error:'Rate limited'} : {ok:false,status:502,error:'AI request unavailable'});
      expect(mock).toHaveBeenCalledTimes(1);
    }
  });
  it('fails safely for rejected requests and pre-aborted inputs',async()=>{
    const mock=vi.fn(async()=>{throw Error('private');});
    vi.stubGlobal('fetch',mock);
    expect(await completeAI(request)).toEqual({ok:false,status:502,error:'AI request unavailable'});
    expect(await streamAI({...request,signal:AbortSignal.abort()})).toMatchObject({ok:false,status:502});
    expect(mock).toHaveBeenCalledTimes(1);
  });
});

describe('provider streams',()=>{
  it('preserves incremental UTF-8 text through split events and never streams reasoning or duplicates final text',async()=>{
    const raw = await sse({type:'response.reasoning_summary_text.delta',delta:'private'},delta('Détérioration'),delta(' à 1730Z'),
      {type:'response.output_text.done',text:'Détérioration à 1730Z'},completed('Détérioration à 1730Z')).text();
    const res = new Response(new ReadableStream({ start(c) {
      for(const byte of new TextEncoder().encode(raw)) c.enqueue(Uint8Array.of(byte));
      c.close();
    } }));
    const {done,body,mock}=await read(res);
    expect(body).toBe('Détérioration à 1730Z');
    expect(done).toEqual({text:body,error:null,stop:'end_turn',usage:{input:30,cacheRead:120,output:60}});
    const req=JSON.parse(String(mock.mock.calls[0][1].body));
    expect(req).toMatchObject({store:false,stream:true,reasoning:{effort:'low'}});
  });
  it('counts cumulative Claude output once, including cached and uncached input from message_start',async()=>{
    const {done,body,mock}=await read(sse(
      {type:'message_start',message:{usage:{input_tokens:10,output_tokens:1,cache_read_input_tokens:50,cache_creation_input_tokens:8}}},
      {type:'content_block_delta',delta:{type:'thinking_delta',thinking:'hidden'}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'Dry'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:26}},
      {type:'message_stop'}),claude);
    expect(body).toBe('Dry');
    expect(done).toEqual({text:body,error:null,stop:'end_turn',usage:{input:10,output:26,cacheRead:50,cacheWrite:8}});
    expect(JSON.parse(String(mock.mock.calls[0][1].body))).toMatchObject({
      system:[{type:'text',text:claude.system,cache_control:{type:'ephemeral'}}],output_config:{effort:'medium'},
    });
  });
  it('never marks provisional or malformed text as cacheable and never exposes error messages',async()=>{
    for(const response of [
      sse(delta('Part'),{type:'response.output_text.done',text:'Part'}),
      sse(delta('Part'),completed('Different')),
      sse(delta('Part'),{type:'response.failed',response:{error:{message:'secret'}}}),
      sse({type:'error',error:{message:'secret'}}),
      new Response('data: secret\n\n'),
    ]) {
      const {done,body}=await read(response);
      expect(done).toMatchObject({text:'',stop:null,error:'The AI response was interrupted.'});
      expect(body).toContain('[The AI response was interrupted.]');
      expect(body).not.toContain('secret');
    }
  });
  it('does not bill using an initial Claude output estimate when final token totals are missing',async()=>{
    const {done}=await read(sse({type:'message_start',message:{usage:{input_tokens:12,output_tokens:1}}},
      {type:'content_block_delta',delta:{type:'text_delta',text:'Summary'}},
      {type:'message_delta',delta:{stop_reason:'end_turn'}}),claude);
    expect(done.stop).toBe('end_turn');
    expect(done.usage).toBeUndefined();
  });
  it('identifies output length, refusal and empty responses',async()=>{
    const truncated = await read(sse(delta('Part'),{type:'response.incomplete',response:{status:'incomplete',
      incomplete_details:{reason:'max_output_tokens'},usage}}));
    expect(truncated.done).toMatchObject({text:'Part',stop:'max_tokens',usage:{input:30,cacheRead:120,output:60}});
    expect(truncated.body).toContain('[The answer was cut off at the length limit.]');
    const refusal=await read(sse({type:'response.refusal.delta',delta:'private'},completed('')));
    expect(refusal.done.stop).toBe('refusal');
    expect(refusal.body.trim()).toBe('[The AI model declined to answer this request.]');
    const empty=await read(sse(completed('')));
    expect(empty.body.trim()).toBe('[The AI model returned no text.]');
  });
  it('allows a bounded inquiry to finish without a reader consuming the stream',async()=>{
    upstream(sse(completed('End')));
    const result=await streamAI(request);
    expect(result.ok && await result.done).toMatchObject({stop:'end_turn',text:'End'});
  });
  it('cancels upstream and settles the result on client and request aborts',async()=>{
    for(const client of [true,false]) {
      const cancel=vi.fn();
      const control=new AbortController();
      upstream(new Response(new ReadableStream({cancel})));
      const result=await streamAI({...request,signal:control.signal});
      if (!result.ok) throw Error('No stream');
      if(client) await result.stream.cancel();
      else control.abort();
      expect(await result.done).toMatchObject({stop:null,error:'The AI response was interrupted.'});
      expect(cancel).toHaveBeenCalledOnce();
    }
  });
});
