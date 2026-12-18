import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRecording, details, nocPrompt, recent, stopRecording, teamsLink, transcript } from '../src/webinar/upmeetApi';

const origin='https://api.upmeet.ai';
const token='test-only-secret';
const signal=new AbortController().signal;
const url='https://teams.microsoft.com/l/meetup-join/19%3ameeting_xyz%40thread.v2/0?context=sample';
const meeting={id:7,name:'Test',status:'finished',summary:{text:'CYYZ:\n• ARR 05 AAR32'},url};
const media=new File(['data'],'recording.mp4',{type:'video/mp4'});

function mock(...results:Response[]) {
  const fetch=vi.fn(async (_url:string|URL,_options:RequestInit)=>{
    const r=results.shift();
    if (!r) throw Error('unexpected request');
    return r;
  });
  vi.stubGlobal('fetch',fetch);
  return fetch.mock.calls;
}
afterEach(()=>vi.unstubAllGlobals());

describe('Upmeet browser integration',()=>{
  it('keeps credentials out of URLs, bodies and storage services',async()=>{
    const calls=mock(Response.json({meetings:[meeting,{...meeting,id:8,deletedAt:'yesterday'}],totalPages:4}),Response.json({meeting}));
    const page=await recent(token,2,signal);
    expect(page.pages).toBe(4);
    expect(page.meetings).toHaveLength(1);
    expect(page.meetings[0].summary).toBe('');
    expect(page.meetings[0]).not.toHaveProperty('url');
    expect((await details(token,7,signal)).summary).toBe(meeting.summary.text);
    expect(calls.map(c=>c[0])).toEqual([origin+'/meetings?scope=user&page=2&maxResultsPerPage=8',origin+'/meetings/7']);
    for (const [,opts] of calls) {
      expect(new Headers(opts.headers).get('x-api-token')).toBe(token);
      expect(opts).toMatchObject({credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',method:'GET'});
      expect(opts.body).toBeUndefined();
    }
  });
  it('accepts Teams join links only and preserves meeting parameters',async()=>{
    expect(teamsLink(url)).toBe(url);
    expect(teamsLink('https://teams.microsoft.com/meet/1234?p=sample')).toBeTruthy();
    const calls=mock();
    for (const bad of ['http://teams.microsoft.com/meet/1','https://teams.microsoft.com.bad.test/meet/1',
      'javascript:alert(1)','https://user@teams.microsoft.com/meet/1','https://teams.microsoft.com/home','123 456 789']) {
      await expect(createRecording(token,{url:bad,name:'',noc:true},signal)).rejects.toThrow('link');
    }
    await expect(details(token,NaN,signal)).rejects.toThrow('invalid');
    await expect(recent('\n',1,signal)).rejects.toThrow('key');
    expect(calls).toHaveLength(0);
  });
  it('requests the NOC format for a new webinar and explicitly ends only that meeting',async()=>{
    const calls=mock(Response.json({meeting:{...meeting,status:'pending'}}),new Response());
    const created=await createRecording(token,{url,name:' NOC ',noc:true},signal);
    expect(created.status).toBe('pending');
    expect(calls[0][0]).toBe(origin+'/meetings/create');
    expect(JSON.parse(calls[0][1].body as string)).toMatchObject({name:'NOC',url,summaryPrompt:{creationMode:'manual',prompt:nocPrompt}});
    expect(calls[0][1].body).not.toContain(token);
    expect(nocPrompt.length).toBeLessThanOrEqual(4000);
    for (const format of ['AAR32','1800Z','LODO+15','CYUL, CYYZ, CYYC, CYVR','Capacity meets demand']) expect(nocPrompt).toContain(format);
    await stopRecording(token,created.id,signal);
    expect(calls[1][0]).toBe(origin+'/meetings/7/end');
    expect(calls.map(c=>c[1].method)).toEqual(['POST','POST']);
  });
  it('separates signed upload from authenticated API calls and supports the default recap',async()=>{
    const putUrl='https://s3.eu-west-1.amazonaws.com/upmeet-user-uploads/example';
    const calls=mock(Response.json({upload:{id:2,putUrl}}),new Response(),Response.json({meeting}));
    await createRecording(token,{file:media,name:'Test',noc:false},signal);
    expect(calls.map(c=>String(c[0]))).toEqual([origin+'/uploads/create',putUrl,origin+'/meetings/create']);
    expect(calls[1][1]).toMatchObject({method:'PUT',redirect:'error',body:media});
    expect(calls[1][1].headers).toBeUndefined();
    expect(JSON.parse(calls[2][1].body as string)).toEqual({uploadId:2,platformId:6,name:'Test'});
  });
  it('does not send bytes to an unrelated domain or process a failed upload',async()=>{
    const calls=mock(Response.json({upload:{id:1,putUrl:'https://s3.amazonaws.com.evil.test/file'}}));
    await expect(createRecording(token,{file:media,noc:true,name:''},signal)).rejects.toThrow('upload');
    expect(calls).toHaveLength(1);
    const failed=mock(Response.json({upload:{id:1,putUrl:'https://s3.amazonaws.com/test'}}),new Response(null,{status:403}));
    await expect(createRecording(token,{file:media,noc:true,name:''},signal)).rejects.toThrow('upload');
    expect(failed).toHaveLength(2);
  });
  it('fetches transcript on demand and uses ordered segments if the full text is missing',async()=>{
    const calls=mock(Response.json({fullTranscription:{text:'  Full text  '}}),new Response(null,{status:404}),
      Response.json({transcriptions:[{sequenceNumber:2,text:'AAR32'},{sequenceNumber:1,text:'CYYZ'}]}));
    expect(await transcript(token,7,signal)).toBe('Full text');
    expect(await transcript(token,7,signal)).toBe('CYYZ\nAAR32');
    expect(calls[0][0]).toBe(origin+'/meetings/7/full-transcription?includeSpeakers=false');
    expect(calls[2][0]).toBe(origin+'/meetings/7/transcriptions');
  });
  it.each([[401,'key'],[403,'key'],[402,'plan'],[429,'limit'],[503,'uncertain']] as const)(
    'does not retry a rejected POST or display provider data (%i)',async(status,error)=>{
      const calls=mock(new Response(token,{status}));
      await expect(createRecording(token,{url,name:'Test',noc:true},signal)).rejects.toEqual(Error(error));
      expect(calls).toHaveLength(1);
    });
  it('rejects mismatched meeting IDs',async()=>{
    mock(Response.json({meeting}));
    await expect(details(token,8,signal)).rejects.toThrow('invalid');
  });
});
