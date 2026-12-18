import {afterEach,expect,it,vi} from 'vitest';
import {renderWebinar,shorthand,webinarLimit} from '../shared/webinar';
import {cleanTranscript} from '../src/webinar/text';
import {SpeechBuffer,hz} from '../src/webinar/audio';
import {handleOcr} from '../server/handlers';
import {sessionToken} from '../server/http';

const fact=(station:string,kind:string,text:string,quote=text,significant=false)=>({station,kind,text,quote,significant});
const render=(items:ReturnType<typeof fact>[])=>renderWebinar({items},items.map(x=>x.station+' '+x.quote).join('\n'));

it('builds English airport bullets in priority order with work and tactics before capacity',()=>{
  const result=render([
    fact('CYEG','work','TWY D clsd, delays 20 min','TWY D closed, delays 20 min',true),
    fact('CYYZ','capacity','Capacity meets demand.','Capacity will meet demand'),
    fact('CYYZ','tmi','Ops: Ground delay program from 18:30z to 1930 UTC','Ground delay program from 1830Z to 1930Z'),
    fact('CYUL','weather','VMC'),
    fact('CYYZ','work','Taxiway B closed'),
    fact('CYYZ','runway','Config: ARR 23/24L DEP 23 AAR 36 planned AAR 44 by 1800z · MINI TRIPLE'),
    fact('CYYZ','weather','Weather: IMC, -SN fm 1500z'),
    fact('CYVR','tmi','Ground stop 1830-1900z'),
    fact('CYYC','weather','VCTS'),
    fact('CYYT','weather','VMC'),
    fact('CYOW','weather','IMC','IMC',true),
  ]);
  expect(result.body).toBe([
    'CYUL:\n• VMC',
    'CYYZ:\n• ARR 23/24L DEP 23 AAR36 planned AAR44 by 1800Z · MINI TRIPLE\n• IMC, -SN fm 1500Z\n• TWY B clsd\n• GDP fm 1830Z to 1930Z\n• Capacity meets demand',
    'CYYC:\n• VCTS','CYVR:\n• GS 1830Z-1900Z','CYEG:\n• TWY D clsd, delays 20 min',
  ].join('\n\n'));
  expect(result.evidence).toHaveLength(9);
});
it('keeps the Toronto mode on the same line, omits unsupported numbers and missing evidence',()=>{
  const r=renderWebinar({items:[
    fact('CYYZ','runway','LODO+15','Land one, depart one with 15 miles-in-trail'),
    fact('CYYZ','runway','AAR 28','AAR twenty eight'),
    fact('CYYZ','runway','ARR 05','ARR 05'),
    fact('CYYZ','weather','IMC','fog'),
    fact('CYUL','runway','LODO','LODO'),
    fact('CYYZ','capacity','Capacity meets demand','absent words'),
    fact('CYYZ','tmi','GDP by 1600z','GDP by 1800z'),
    fact('CYYZ','work','not mentioned','fog'),
    fact('CYYZ','work','WIP 2700Z','WIP 2700Z'),
    fact('CYYZ','work','TWY A clsd at 1300 local','TWY A clsd at 1300 local'),
  ]},'CYYZ Land one, depart one with 15 miles-in-trail. AAR twenty eight. ARR 05. fog. LODO. GDP by 1800z. WIP 2700Z. TWY A clsd at 1300 local.');
  expect(r.body).toBe('CYYZ:\n• ARR 05 · AAR28 · LODO+15');
  expect(r.withheld).toBe(7);
});
it('normalizes operational shorthand and retains reported management of overages',()=>{
  expect(shorthand('Approval requests, 5 minutes-in-trail, 20 miles in trail, flight information region')).toBe('APREQs, 5 MINIT, 20 MIT, FIR');
  expect(shorthand('Airport Acceptance Rate 32 planned AAR 44 by 18Z')).toBe('AAR32 planned AAR44 by 1800Z');
  const r=render([fact('CYUL','capacity','Overages 1800z–2000z handled with APREQs')]);
  expect(r.body).toBe('CYUL:\n• Overages 1800Z–2000Z handled with APREQs');
});
it('strips caption cues while retaining times in the spoken words',()=>{
  expect(cleanTranscript('WEBVTT\n\n1\n00:01:10.001 --> 00:01:20.301\n<v YYZ>GDP at 1830Z</v>\n\n2\n00:01:21,001 --> 00:01:25,000\nRWY 05')).toBe('YYZ · GDP at 1830Z\nRWY 05');
  expect(cleanTranscript('CYVR\nAAR 40')).toBe('CYVR\nAAR 40');
});
it('streams mixed sample rates without dropping the tail or transcribing silent windows',()=>{
  const slices:number[]=[];
  const pcm=new SpeechBuffer(a=>slices.push(a.length));
  for(let i=0;i<100;i++) pcm.add(new Float32Array(441).fill(.2),44100);
  pcm.add(new Float32Array(48000*26).fill(.3),48000);
  pcm.add(new Float32Array(hz).fill(.25),hz); pcm.flush();
  pcm.add(new Float32Array(hz*27),hz); pcm.flush();
  expect(slices[0]).toBe(hz*27);
  expect(slices).toHaveLength(2);
  expect(slices[1]).toBeGreaterThanOrEqual(hz-1);
});
const request=async(body:unknown,auth=true)=>handleOcr(new Request('https://example.test/api/ocr?what=webinar',{
  method:'POST',headers:{'x-vigie-ai':'claude','content-type':'application/json',cookie:auth?'vigie_session='+await sessionToken('test'):''},
  body:JSON.stringify(body)}));
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it('uses only the provided text behind the session guard, never unrelated data or incomplete output',async()=>{
  vi.stubEnv('VIGIE_PASSCODE','test'); vi.stubEnv('ANTHROPIC_API_KEY','mock');
  const reply={stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({items:[fact('CYUL','runway','AAR 32')]})}]};
  const api=vi.fn(async(_url:string,_opts:RequestInit)=>Response.json(reply));
  vi.stubGlobal('fetch',api);
  expect((await request({},false)).status).toBe(401);
  expect((await request({source:'   '})).status).toBe(400);
  expect((await request({source:'a'.repeat(webinarLimit+1)})).status).toBe(413);
  expect(api).not.toHaveBeenCalled();
  const r=await request({source:'CYUL AAR 32',raw:'SECRET',media:'RECORDING'});
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  expect((await r.json()).body).toBe('CYUL:\n• AAR32');
  const sent=String(api.mock.calls[0][1].body);
  expect(sent).not.toMatch(/SECRET|RECORDING/);
  expect(JSON.parse(sent).messages).toEqual([{role:'user',content:JSON.stringify({source:'CYUL AAR 32'})}]);
  expect((await request({source:'VMC'})).status).toBe(422);
  reply.stop_reason='max_tokens';
  expect((await request({source:'CYUL AAR 32'})).status).toBe(502);
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await request({source:'CYUL AAR 32'})).status).toBe(501);
});

it('does not add a zone, station, positive capacity conclusion, mode or tactical restriction without support',()=>{
  const wrong=[
    fact('CYYZ','work','RWY clsd fm 1800Z','RWY closed 1800s allure'),
    fact('CYYZ','weather','VMC fm 1300Z','VMC from 1300 local'),
    fact('CYYZ','tmi','GS','no ground stop'),
    fact('CYYZ','runway','MINI TRIPLE','TRIPLE'),
    fact('CYYZ','runway','AAR26','RWY 26'),
    fact('CYYZ','capacity','Capacity meets demand','demand exceeds capacity'),
    fact('CYYZ','capacity','Capacity meets demand','VMC, nothing to report'),
    fact('CYHZ','weather','VMC','VMC',true),
  ];
  expect(render(wrong).body).toBe('');
  expect(renderWebinar({items:[fact('CYVR','weather','VMC')]},'Toronto VMC').body).toBe('');
  expect(renderWebinar({items:[fact('CYVR','weather','VMC')]},'Vancouver VMC').body).toBe('CYVR:\n• VMC');
  expect(render([fact('CYVR','capacity','Capacity meets demand','demand will remain within capacity')]).body)
    .toBe('CYVR:\n• Capacity meets demand');
});
