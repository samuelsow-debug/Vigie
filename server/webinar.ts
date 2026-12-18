import { renderWebinar, webinarLimit, webinarPrompt } from '../shared/webinar';
import { env, errorJson, json } from './http';

const attempts:number[]=[];
export async function webinarEmail(req:Request) {
  if (req.method!=='POST') return errorJson('POST required',405);
  const key=env('ANTHROPIC_API_KEY');
  if (!env('VIGIE_PASSCODE')?.trim() || !key) return errorJson('Webinar drafting unavailable',501);
  if (req.headers.get('content-type')?.split(';')[0]!=='application/json') return errorJson('JSON required',415);
  const raw=await req.text();
  if (raw.length>webinarLimit*3) return errorJson('Source too long',413);
  let source;
  try {source=JSON.parse(raw)?.source;} catch {return errorJson('Invalid request');}
  if (typeof source!=='string'||!source.trim()) return errorJson('Source required');
  if (source.length>webinarLimit) return errorJson('Source too long',413);
  const now=Date.now();
  while(attempts.length && now-attempts[0]>60000) attempts.shift();
  if (attempts.length>=6) return errorJson('Please retry shortly',429);
  attempts.push(now);
  // No live feeds, media, correspondence, previous drafts, or shift log are included.
  let result;
  try {
    const response=await fetch('https://api.anthropic.com/v1/messages',{
      method:'POST',signal:AbortSignal.any([req.signal,AbortSignal.timeout(105000)]),
      headers:{'x-api-key':key,'anthropic-version':'2023-06-01','content-type':'application/json'},
      body:JSON.stringify({model:env('ANTHROPIC_MODEL')||'claude-sonnet-5-5',max_tokens:10000,
        system:webinarPrompt,messages:[{role:'user',content:JSON.stringify({source})}]}),
    });
    if (!response.ok) return errorJson('Drafting unavailable',response.status===429?429:502);
    result=await response.json();
  } catch {return errorJson('Drafting unavailable',502);}
  try {
    if (result.stop_reason!=='end_turn') return errorJson('Incomplete result',502);
    const text=result.content.filter((x:{type:string})=>x.type==='text').map((x:{text:string})=>x.text).join('');
    const draft=renderWebinar(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')),source);
    return draft.body?json(draft):errorJson('No supported items found',422);
  } catch {return errorJson('Invalid draft',502);}
}
