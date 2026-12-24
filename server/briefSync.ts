import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { get, put } from '@vercel/blob';
import { env, errorJson, json, visitor } from './http';
import { decodeSnapshot, type Snapshot } from '../src/savedBriefing';

type RecordData = { revision:number; operation:string; value:Snapshot|null };
const limit = 160_000;
function key() {
  const secret=Buffer.from(env('VIGIE_DATA_KEY') ?? '', 'base64');
  if(secret.length!==32) throw Error('Missing data key');
  return hkdfSync('sha256',secret,'vigie-briefings','personal-v1',32);
}

function seal(path:string, data:RecordData) {
  const iv=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',key(),iv);
  c.setAAD(Buffer.from(path));
  const contents=Buffer.concat([c.update(JSON.stringify(data)),c.final()]);
  return Buffer.concat([iv,c.getAuthTag(),contents]);
}

async function load(path:string):Promise<{data:RecordData;etag?:string}> {
  const result=await get(path,{access:'private',useCache:false,abortSignal:AbortSignal.timeout(7000)});
  if(!result) return {data:{revision:0,operation:'',value:null}};
  if(result.statusCode!==200 || !result.blob.etag || result.blob.size>limit+1024) throw Error('Unavailable');
  const bytes=Buffer.from(await new Response(result.stream).arrayBuffer());
  const d=createDecipheriv('aes-256-gcm',key(),bytes.subarray(0,12));
  d.setAAD(Buffer.from(path));
  d.setAuthTag(bytes.subarray(12,28));
  const data:RecordData=JSON.parse(Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString());
  return {data,etag:result.blob.etag};
}

// The URL never chooses the account. A stale tab cannot publish to a new login.
export async function briefSync(req:Request) {
  try {
    if(!env('VIGIE_PASSCODE')?.trim() || (env('VERCEL_ENV') && env('VERCEL_ENV')!=='production'))
      return errorJson('Disabled',403);
    const url=new URL(req.url);
    if(req.method!=='POST' || req.headers.get('origin')!==url.origin ||
        req.headers.get('content-type')!=='application/json') return errorJson('Same-origin POST required',403);
    const who=await visitor(req);
    if(!who) return errorJson('Sign in',401);
    if(!who.user) return errorJson('Personal account required',403);
    if(Number(req.headers.get('content-length'))>limit) return errorJson('Too large',413);
    const raw=await req.text();
    if(Buffer.byteLength(raw)>limit) return errorJson('Too large',413);
    const b=JSON.parse(raw || 'null');
    if(!b || b.owner!=='user:'+who.user.name) return errorJson('Account changed',403);
    if(typeof b.icao!=='string' || !/^[A-Z0-9]{4}$/.test(b.icao) ||
        (b.kind!=='wx' && b.kind!=='capacity')) return errorJson('Invalid briefing');
    const path='vigie/briefings/v1/'+who.user.id+'/'+b.icao+'-'+b.kind+'.bin';
    if(b.action==='read') return json((await load(path)).data);
    if(b.action!=='write' || !Number.isSafeInteger(b.base) || b.base<0 ||
        typeof b.operation!=='string' || !/^[a-f0-9-]{36}$/.test(b.operation)) return errorJson('Invalid update');
    const value=b.value===null ? null : decodeSnapshot(JSON.stringify(b.value));
    if(b.value!==null && !value) return errorJson('Invalid snapshot');
    const {data,etag}=await load(path);
    if(data.operation===b.operation) return json(data);
    if(data.revision!==b.base) return json(data,{status:409});
    // A clear keeps only the revision marker, so an offline copy cannot restore it.
    const next={revision:data.revision+1,operation:b.operation,value};
    try {
      await put(path,seal(path,next),{access:'private',contentType:'application/octet-stream',
        addRandomSuffix:false,abortSignal:AbortSignal.timeout(8000),
        ...(etag ? {ifMatch:etag} : {allowOverwrite:false})});
    } catch {
      const latest=(await load(path)).data;
      if(latest.operation===b.operation) return json(latest);
      if(latest.revision!==data.revision) return json(latest,{status:409});
      throw Error('Storage unavailable');
    }
    return json(next);
  } catch (e) {
    return e instanceof SyntaxError ? errorJson('Invalid data') : errorJson('Sync unavailable',503);
  }
}
