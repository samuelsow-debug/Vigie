import { getCache } from '@vercel/functions';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { isCapture, utcDay, type Capture } from '../shared/archive';
import { env, errorJson, guard, json } from './http';

const dayMs=86400000;
const cache=()=>getCache({namespace:'vigie-memory-v4'});
const durable=()=>Boolean(env('BLOB_READ_WRITE_TOKEN')?.trim() || env('BLOB_STORE_ID')?.trim());
const cacheKey=(day:string)=>durable()?'private-'+day:day;
const pathOf=(day:string)=>'vigie/v4/'+day+'.bin';

function key(){
  const key=Buffer.from(env('VIGIE_DATA_KEY')??'','base64');
  if(key.length!==32) throw Error('Archive key unavailable');
  return hkdfSync('sha256',key,'vigie-v4','operational-history',32);
}

// Protect the stored daily file independently of the private store and the VIGIE passcode.
export function sealDay(day:string,points:Capture[]) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(Buffer.from(pathOf(day)));
  const bytes=Buffer.concat([cipher.update(gzipSync(JSON.stringify(points))),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
}
export function readDay(day:string,data:Buffer):Capture[] {
  const decipher=createDecipheriv('aes-256-gcm',key(),data.subarray(0,12));
  decipher.setAAD(Buffer.from(pathOf(day)));
  decipher.setAuthTag(data.subarray(12,28));
  const raw=Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]);
  const points=JSON.parse(gunzipSync(raw,{maxOutputLength:6_000_000}).toString('utf8'));
  if(!Array.isArray(points)||points.length>100||points.some(p=>!isCapture(p)||p.source!=='server'||utcDay(p.at)!==day))
    throw Error('Archive invalid');
  return points;
}
async function privateDay(day:string) {
  const result=await get(pathOf(day),{access:'private',useCache:false});
  if(!result) return {points:[] as Capture[],etag:undefined};
  if(result.statusCode!==200 || !result.blob.etag || result.blob.size>2_000_000) throw Error('Invalid day');
  const bytes=Buffer.from(await new Response(result.stream).arrayBuffer());
  return {points:readDay(day,bytes),etag:result.blob.etag};
}
async function cachedDay(day:string,cacheId=cacheKey(day)):Promise<Capture[]|null>{
  const data=await cache().get(cacheId);
  return typeof data==='string'?readDay(day,Buffer.from(data,'base64')):null;
}
async function remember(day:string,bytes:Buffer){
  await cache().set(cacheKey(day),bytes.toString('base64'),{ttl:durable()?600:7*86400,name:'vigie-history'});
}

async function saveOnce(point:Capture,stage:(name:string)=>void) {
  if(!isCapture(point)||point.source!=='server') throw Error('Invalid capture');
  const day=utcDay(point.at);
  // Read the storage API's version before the content. A concurrent change will
  // reject our conditional PUT instead of letting an older snapshot win.
  stage('metadata');
  const meta=durable()?await head(pathOf(day)).catch(error=>{
    if(error instanceof BlobNotFoundError) return null;
    throw error;
  }):null;
  stage('read');
  const stored=durable()?await privateDay(day):null;
  if(stored && Boolean(meta)!==Boolean(stored.etag)) throw new BlobPreconditionFailedError();
  if(meta && !meta.etag) throw Error('Missing file version');
  // On the first private write only, carry over this UTC day's encrypted server samples.
  // Never replace a private file with a stale cache, even after a temporary read error.
  const firstWrite=stored!==null && stored.etag===undefined;
  stage('merge');
  const points=stored && !firstWrite ? stored.points : (await cachedDay(day,day))??[];
  const duplicate=points.some(p=>Math.abs(p.at-point.at)<60_000);
  if(duplicate && !firstWrite) return;
  if(!duplicate && points.length>=100) throw Error('Daily capture limit');
  const data=sealDay(day,duplicate?points:[...points,point]);
  if(durable()){
    const etag=meta?.etag;
    stage(firstWrite?'create':'update');
    await put(pathOf(day),data,{access:'private',addRandomSuffix:false,contentType:'application/octet-stream',
      ...(etag?{ifMatch:etag}:{allowOverwrite:false})});
    // Verify each new file directly before serving it, including earlier server captures.
    if(firstWrite){
      stage('verify');
      const saved=await privateDay(day);
      const times=new Set(saved.points.map(p=>p.at));
      if(points.some(p=>!times.has(p.at)) || (!duplicate && !times.has(point.at))) throw Error('Incomplete archive');
      await remember(day,sealDay(day,saved.points)).catch(()=>{});
    }else await remember(day,data).catch(()=>{});
  }else{
    await remember(day,data);
    // The runtime cache is best effort. A successful invocation must have a readable result.
    if(!(await cachedDay(day))?.some(p=>p.at===point.at)) throw Error('Capture not retained');
  }
}

export async function saveCapture(point:Capture) {
  let phase='validation';
  for(let attempt=0;attempt<2;attempt++){
    try { return await saveOnce(point,name=>{phase=name;}); }
    catch(error){
      if(attempt===0 && error instanceof BlobPreconditionFailedError) continue;
      // Keep request data, provider messages, and credentials out of the logs.
      if(env('VERCEL')==='1'){
        const kind=error instanceof Error?error.constructor.name:'Error';
        console.error('Archive failure',phase,/^Blob[A-Za-z]+Error$/.test(kind)?kind:'Error');
      }
      throw error;
    }
  }
}

async function loadDay(day:string) {
  const cached=await cachedDay(day).catch(e=>{ if(!durable()) throw e; return null; });
  if(cached) return cached;
  if(!durable()) return [];
  const {points}=await privateDay(day);
  await remember(day,sealDay(day,points)).catch(()=>{});
  return points;
}

export async function readArchive(req:Request) {
  if(!env('VIGIE_PASSCODE')?.trim() || env('VERCEL_ENV')!=='production') return errorJson('Disabled',403);
  const denied=await guard(req);
  if(denied) return denied;
  const now=Date.now(),today=utcDay(now);
  const date=new URL(req.url).searchParams.get('day');
  const days=new Set([today,utcDay(now-dayMs)]);
  if(date){
    const ms=Date.parse(date+'T00:00:00Z');
    if(!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(ms) || utcDay(ms)!==date ||
      date>today || date<(durable()?'2026-12-18':utcDay(now-6*dayMs))) return errorJson('Invalid date');
    days.add(date);
    if(date<today) days.add(utcDay(ms+dayMs));
  }
  const result=await Promise.allSettled([...days].map(loadDay));
  const points=result.flatMap(r=>r.status==='fulfilled'?r.value:[]).filter(p=>p.at<=now);
  return json({points,mode:durable()?'private':'cache',partial:result.some(r=>r.status==='rejected')});
}
