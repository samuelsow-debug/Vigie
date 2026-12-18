import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureRow, isCapture, type Capture } from '../shared/archive';
import { parseTaf } from '../shared/taf';
import { parseMetar } from '../shared/metar';
import { parseAadc } from '../shared/aadc';
import { appendLocal, previousCall } from '../src/shift/useArchive';
import { readArchive, readDay, saveCapture, sealDay } from '../server/archiveStore';
import { sessionToken } from '../server/http';
import { captureOnce } from '../server/capture';
import { GET } from '../server/entries/health';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';

const cache=vi.hoisted(()=>new Map<string,string>());
vi.mock('@vercel/functions',()=>({getCache:()=>cache}));
vi.mock('@vercel/blob',async original=>({...await original<typeof import('@vercel/blob')>(),get:vi.fn(),head:vi.fn(),put:vi.fn()}));
const id='CYYZ',date='2026-12-18',at=Date.parse(date+'T15:37:00Z');
const taf=parseTaf('TAF CYYZ 181140Z 1812/1912 22010KT P6SM SCT030 FM181800 24015KT 2SM -SN OVC008',new Date(at))!;
const metar=parseMetar('METAR CYYZ 181500Z 24008KT 10SM SCT030 04/M01 A2999 RMK SC4',new Date(at))!;
function sample(){
  const data=parseAadc({name:id,year:2026,month:12,day:18,dateTime:'181535',rates:['32','36'],
    timeBuckets:['1500','1515','1530','1545','1600'].map((time,i)=>({time,day:18,
      counts:[{type:'STATUS',name:i===0?'Arrived':'Flight Active',count:1}],
      flights:[{acid:'PRIVATE123',origin:'CYUL'}]}))},new Date(at));
  return {ok:true,fetchedAt:new Date(at).toISOString(),data};
}
const point:Capture={at,source:'server',rows:[captureRow(id,at,{taf,metar,entry:sample()})!]};
const req=async(day='')=>new Request('https://vigieaero.ca/api/health?what=archive'+day,
  {headers:{cookie:'vigie_session='+await sessionToken('test')}});
beforeEach(()=>{
  vi.stubEnv('VIGIE_PASSCODE','test');
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN','');
  vi.stubEnv('BLOB_STORE_ID','');
  vi.stubEnv('VIGIE_DATA_KEY',Buffer.alloc(32,42).toString('base64'));
  vi.useFakeTimers(); vi.setSystemTime(at); cache.clear();
  vi.mocked(head).mockRejectedValue(new BlobNotFoundError());
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.resetAllMocks();});
describe('archive boundaries',()=>{
  it('preserves the published rate, strips flights and rejects unconfirmed arrival totals',()=>{
    expect(isCapture(point)).toBe(true);
    const row=point.rows[0];
    expect(row.slots.find(s=>s.at===Date.parse(date+'T15:00Z'))?.arrived).toBe(1);
    expect(row.slots.find(s=>s.at===Date.parse(date+'T15:15Z'))?.arrived).toBeNull();
    expect(row.slots.find(s=>s.at===Date.parse(date+'T16:00Z'))?.fsm).toBe(36);
    expect(JSON.stringify(row)).not.toContain('PRIVATE123');
    expect(captureRow(id,at,{entry:{...sample(),stale:true}})).toBeNull();
    expect(captureRow('CYUL',at,{taf,metar,entry:sample()})).toBeNull();
    expect(captureRow('CYYT',at,{taf,metar,entry:sample()})).toBeNull();
  });
  it('isolates server samples, preserves exact time, and never backfills a missed call',()=>{
    const call=previousCall([point],at+8*60000);
    expect(call?.at).toBe(at);
    expect(call?.rows[0].slots.some(s=>s.main.includes('OVC008'))).toBe(true);
    expect(previousCall([point],at+16*60000)).toBeNull();
    expect(previousCall([point],at-60000)).toBeNull();
    expect(previousCall([{...point,source:'local'}],at)).toBeNull();
    const local={...point,source:'local' as const};
    expect(appendLocal([point,local,{...local,at:at-3*86400000}],local)).toEqual([local]);
  });
  it('rejects missing sessions, unprotected deployments and invalid date requests',async()=>{
    expect((await GET(new Request('https://vigieaero.ca/api/health?what=archive'))).status).toBe(401);
    expect((await readArchive(await req('&day=2026-02-31'))).status).toBe(400);
    expect((await readArchive(await req('&day=2026-12-19'))).status).toBe(400);
    vi.stubEnv('VIGIE_PASSCODE','');
    expect((await GET(await req())).status).toBe(403);
    await captureOnce(); expect(cache.size).toBe(0);
  });
  it('rejects corrupted files, renamed files and wrong keys',()=>{
    const buf=sealDay(date,[point]);
    expect(readDay(date,buf)).toEqual([point]);
    expect(()=>readDay('2026-12-17',buf)).toThrow();
    buf[35]^=1;
    expect(()=>readDay(date,buf)).toThrow();
    vi.stubEnv('VIGIE_DATA_KEY','');
    expect(()=>sealDay(date,[point])).toThrow();
  });
  it('stores only encrypted, server-created points and deduplicates retries',async()=>{
    await saveCapture(point);await saveCapture(point);
    expect(cache.get(date)).not.toContain('CYYZ');
    const res=await GET(await req());
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toEqual({points:[point],mode:'cache',partial:false});
    await expect(saveCapture({...point,source:'local'})).rejects.toThrow();
  });
  it('migrates cached captures on the first private write and reopens the encrypted file',async()=>{
    const earlier={...point,at:at-1800000};
    await saveCapture(earlier);
    vi.stubEnv('BLOB_STORE_ID','store_test');
    let file:Buffer|undefined;
    vi.mocked(put).mockImplementation(async(_name,bytes)=>{file=bytes as Buffer;return {} as any;});
    vi.mocked(get).mockImplementation(async name=>file && name==='vigie/v4/'+date+'.bin'
      ? {statusCode:200,stream:new Response(new Uint8Array(file)).body!,blob:{size:file.length,etag:'v1'}} as any : null);
    await saveCapture(point);
    expect(vi.mocked(put).mock.calls[0][2]).toMatchObject({access:'private',allowOverwrite:false});
    expect(get).toHaveBeenCalledTimes(2);
    expect(file!.includes('CYYZ')).toBe(false);
    vi.mocked(head).mockResolvedValue({etag:'v1'} as any);
    cache.clear();
    expect(await (await readArchive(await req())).json()).toEqual({mode:'private',partial:false,points:[earlier,point]});
    await saveCapture(point);
    expect(put).toHaveBeenCalledTimes(1);
  });
  it('migrates even if the latest sample is a retry and detects failed storage verification',async()=>{
    await saveCapture(point);
    vi.stubEnv('BLOB_READ_WRITE_TOKEN','mock');
    vi.mocked(get).mockResolvedValue(null);
    await expect(saveCapture(point)).rejects.toThrow('Incomplete archive');
    expect(readDay(date,vi.mocked(put).mock.calls[0][1] as Buffer)).toEqual([point]);
    expect(cache.has('private-'+date)).toBe(false);
  });
  it('never overwrites a private archive with cached data after a read error',async()=>{
    await saveCapture(point);
    vi.stubEnv('BLOB_READ_WRITE_TOKEN','mock');
    vi.mocked(get).mockRejectedValue(new Error('unavailable'));
    await expect(saveCapture({...point,at:at+1800000})).rejects.toThrow('unavailable');
    expect(put).not.toHaveBeenCalled();
    expect(await (await readArchive(await req())).json()).toEqual({points:[],mode:'private',partial:true});
  });
  it('uses a private, conditional write and reads the complete UTC day',async()=>{
    vi.stubEnv('BLOB_READ_WRITE_TOKEN','mock');
    const prior={...point,at:at-3600000};
    vi.mocked(head).mockResolvedValue({etag:'version'} as any);
    vi.mocked(get).mockResolvedValue({statusCode:200,stream:new Response(new Uint8Array(sealDay(date,[prior]))).body!,
      blob:{size:800,etag:'"version"'}} as any);
    await saveCapture(point);
    const [name,bytes,opts]=vi.mocked(put).mock.calls[0];
    expect(name).toBe('vigie/v4/2026-12-18.bin');
    expect(opts).toMatchObject({access:'private',ifMatch:'version'});
    expect(readDay(date,bytes as Buffer)).toEqual([prior,point]);
  });
  it('rereads and merges after a concurrent write without making an unconditional update',async()=>{
    vi.stubEnv('BLOB_STORE_ID','store_test');
    const prior={...point,at:at-3600000},additional={...point,at:at-1800000};
    const dayFile=(points:Capture[])=>({statusCode:200,
      stream:new Response(new Uint8Array(sealDay(date,points))).body!,blob:{size:800,etag:'day'}} as any);
    vi.mocked(head).mockResolvedValueOnce({etag:'a'} as any).mockResolvedValueOnce({etag:'b'} as any);
    vi.mocked(get).mockResolvedValueOnce(dayFile([prior])).mockResolvedValueOnce(dayFile([prior,additional]));
    vi.mocked(put).mockRejectedValueOnce(new BlobPreconditionFailedError()).mockResolvedValueOnce({} as any);
    await saveCapture(point);
    const writes=vi.mocked(put).mock.calls;
    expect(writes.map(c=>c[2].ifMatch)).toEqual(['a','b']);
    expect(readDay(date,writes[1][1] as Buffer)).toEqual([prior,additional,point]);
  });
  it('does not update a missing or inconsistent file after two conflicting reads',async()=>{
    vi.stubEnv('BLOB_STORE_ID','store_test');
    vi.mocked(head).mockResolvedValue({etag:'v1'} as any);
    vi.mocked(get).mockResolvedValue(null);
    await expect(saveCapture(point)).rejects.toBeInstanceOf(BlobPreconditionFailedError);
    expect(head).toHaveBeenCalledTimes(2);
    expect(put).not.toHaveBeenCalled();
  });
});
