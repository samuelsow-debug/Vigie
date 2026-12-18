import { aiTarget, checkedComplete } from './ai';
import { renderWebinar, webinarLimit, webinarPrompt } from '../shared/webinar';
import { env, errorJson, json } from './http';

const attempts:number[]=[];
export async function webinarEmail(req:Request) {
  if (req.method!=='POST') return errorJson('POST required',405);
  if(!env('VIGIE_PASSCODE')?.trim()) return errorJson('Service unavailable',501);
  const target=aiTarget(req,'extract');
  if(target instanceof Response) return target;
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
  const result=await checkedComplete({...target,signal:req.signal,timeoutMs:105000,maxTokens:10000,
    system:webinarPrompt,user:JSON.stringify({source})});
  if(result instanceof Response) return result;
  if(result.stop!=='end_turn') return errorJson('Incomplete result',502);
  try {
    const text=result.text;
    const draft=renderWebinar(JSON.parse(text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')),source);
    return draft.body?json(draft):errorJson('No supported items found',422);
  } catch {return errorJson('Invalid draft',502);}
}
