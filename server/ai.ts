import { waitUntil } from '@vercel/functions';
import { ASSESS_EFFORT, ASSESS_MODEL } from './assess';
import { env, errorJson, json } from './http';
import { budgetStatus, BudgetError, reserveAI, setBudget } from './aiLedger';
import { completeAI, streamAI, type AIRequest, type Usage } from './aiTransport';

type Provider = AIRequest['provider'];
export type Target = Pick<AIRequest, 'provider' | 'key' | 'model' | 'effort'>;
type Feature = 'weather' | 'assessment' | 'extract';

// Standard US dollars per million tokens. A new model must be priced before it can run.
// https://developers.openai.com/api/docs/models/gpt-5.4-mini
// https://platform.claude.com/docs/en/about-claude/pricing
const rates = {
  'gpt-5.4-mini':      { provider:'openai', input:0.75, output:4.5, write:0.75, read:0.075 },
  'claude-sonnet-5-5': { provider:'claude', input:2, output:10, write:2.5, read:0.1 },
  'claude-opus-5-5':   { provider:'claude', input:4, output:20, write:5, read:0.2 },
  'claude-fable-5-2':  { provider:'claude', input:8, output:40, write:10, read:0.2 },
} as const;
const rateFor = (provider:Provider, model:string) => {
  if (!Object.hasOwn(rates, model)) return null;
  const rate=rates[model as keyof typeof rates];
  return rate.provider===provider ? rate : null;
};
function modelFor(provider:Provider, task:Feature):string {
  if(provider==='openai') return 'gpt-5.4-mini';
  if(task==='extract') return env('ANTHROPIC_MODEL') || 'claude-sonnet-5-5';
  return (task==='weather' && env('ANTHROPIC_WXDISC_MODEL')) || env('ANTHROPIC_ASSESS_MODEL') || ASSESS_MODEL;
}
const keyFor=(p:Provider)=>(env(p==='openai'?'OPENAI_API_KEY':'ANTHROPIC_API_KEY')??'').trim();

export function aiTarget(req:Request,task:Feature):Target|Response {
  const selected=req.headers.get('x-vigie-ai');
  // Older clients may auto-generate for Claude. Never silently send those requests to a new destination.
  if(!selected && env('VERCEL_ENV')) return errorJson('Reload Vigie and select your AI provider.',409);
  const provider=selected??'openai';
  if(provider!=='claude' && provider!=='openai') return errorJson('Invalid AI provider');
  const key=keyFor(provider), model=modelFor(provider,task);
  if(!key || !rateFor(provider,model)) return json({configured:false,error:'Selected AI provider is not configured.'},{status:501});
  const effort=provider==='openai' ? (task==='extract'?'none':'low') :
    (task==='weather' && env('ANTHROPIC_WXDISC_EFFORT')) || env('ANTHROPIC_ASSESS_EFFORT') || ASSESS_EFFORT;
  return {provider,key,model,effort};
}
function describe(provider:Provider){
  const model=modelFor(provider,'assessment');
  const priced=(['assessment','weather','extract'] as const).every(task=>rateFor(provider,modelFor(provider,task)));
  return {configured:Boolean(keyFor(provider)) && priced,model:priced?model:''};
}
export async function aiSettings(req:Request,save:boolean){
  if(!env('VIGIE_PASSCODE')?.trim()) return errorJson('Protected session required',403);
  if(req.method!==(save?'POST':'GET')) return errorJson('Unsupported method',405);
  try {
    const providers={openai:describe('openai'),claude:describe('claude')};
    if(!save) return json({providers,budget:await budgetStatus()});
    if(req.headers.get('x-vigie-settings')!=='1'||req.headers.get('content-type')?.split(';')[0]!=='application/json')
      return errorJson('Invalid settings request',403);
    const payload=await req.text();
    if(payload.length>256) return errorJson('Invalid settings request',413);
    let limits;
    try {limits=JSON.parse(payload);}catch{return errorJson('Invalid limits');}
    if(!Number.isFinite(limits?.dailyUSD)||!Number.isFinite(limits?.monthlyUSD)) return errorJson('Invalid limits');
    return json({providers,budget:await setBudget(limits.dailyUSD,limits.monthlyUSD)});
  } catch(e){return budgetFailure(e);}
}
function budgetFailure(error:unknown) {
  const status=error instanceof BudgetError?error.status:503;
  return errorJson(status===402?'AI budget reached':status===429?'AI usage limit reached':
    status===400?'Invalid AI limits':'AI budget unavailable',status);
}

// Reserve conservatively before each provider call. Text is bounded in UTF-8 bytes, not by
// a characters-per-token average. Allow for provider framing, image tokens and cache writes.
export function reservationUSD(o:AIRequest) {
  const rate=rateFor(o.provider,o.model);
  if(!rate||!Number.isSafeInteger(o.maxTokens)||o.maxTokens<1||o.maxTokens>16000) throw Error('Invalid request limits');
  let input=1024+Buffer.byteLength(o.system);
  if(typeof o.user==='string') input+=Buffer.byteLength(o.user);
  else for(const block of o.user){
    if(block.type==='image') input+=16384;
    else if(block.type==='text' && typeof block.text==='string') input+=64+Buffer.byteLength(block.text);
    else throw Error('Invalid input');
  }
  return Math.ceil(input*rate.write+o.maxTokens*rate.output)/1e6;
}
export function costUSD(o:Target,usage:Usage) {
  const rate=rateFor(o.provider,o.model);
  const {input,output,cacheRead=0,cacheWrite=0}=usage;
  if(!rate || [input,output,cacheRead,cacheWrite].some(n=>!Number.isSafeInteger(n)||n<0)) throw Error('Missing usage');
  return Math.ceil(input*rate.input+output*rate.output+cacheWrite*rate.write+cacheRead*rate.read)/1e6;
}
async function authorize(o:AIRequest){
  if(o.signal?.aborted) return errorJson('Request cancelled',408);
  try {
    const settle=await reserveAI(reservationUSD(o));
    return async(usage?:Usage)=>{
      // Without a reliable receipt (timeout, client disconnect, ledger outage), keep the full hold.
      if(!usage) return;
      try {await settle(costUSD(o,usage));}catch{ /* conservative hold remains */ }
    };
  }catch(e){return budgetFailure(e);}
}
export async function checkedComplete(o:AIRequest) {
  const settle=await authorize(o);
  if(settle instanceof Response) return settle;
  const r=await completeAI(o);
  if(!r.ok) return errorJson(r.error,r.status);
  await settle(r.usage);
  return r;
}
export async function checkedStream(o:AIRequest) {
  const settle=await authorize(o);
  if(settle instanceof Response) return settle;
  const r=await streamAI(o);
  if(!r.ok) return errorJson(r.error,r.status);
  const done=r.done.then(async d=>{await settle(d.usage);return d;});
  if(env('VERCEL')==='1') waitUntil(done.catch(()=>{}));
  return {stream:r.stream,done};
}
