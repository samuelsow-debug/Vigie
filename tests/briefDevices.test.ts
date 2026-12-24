import {afterEach,expect,it,vi} from 'vitest';
import {slot,type Snapshot} from '../src/savedBriefing';
import {save,sync,resolve,stateOf,flush} from '../src/briefSync';

vi.mock('../src/store',()=>({useLive:{getState:()=>({ui:{authRequired:false}}),subscribe:()=>{}}}));
const a={owner:'user:example',demo:false,kind:'wx' as const,icao:'CYUL'};
const key=slot(a.owner,a.demo,a.kind,a.icao);
const value:Snapshot={text:'old report',provider:'openai',model:'test',done:true,at:'2026-12-24T11:00:00Z',
  from:100,to:200,sources:[],sig:'data'};
afterEach(()=>vi.unstubAllGlobals());
it('imports existing local reports, syncs edits, and protects clears from old and offline devices',async()=>{
  const pc=Object.assign({[key]:JSON.stringify(value)},{
    getItem(k:string){return (this as any)[k] ?? null;},
    setItem(k:string,v:string){(this as any)[k]=v;}
  });
  const tablet={...pc};
  vi.stubGlobal('window',new EventTarget());
  vi.stubGlobal('localStorage',pc);
  let cloud={value:null as Snapshot|null,revision:0,operation:''};
  let online=true;
  const api=vi.fn(async (_url:string,init:RequestInit)=>{
    if(!online) throw Error('Offline');
    const b=JSON.parse(String(init.body));
    if(b.action==='write'){
      if(b.base!==cloud.revision) return Response.json(cloud,{status:409});
      cloud={value:b.value,revision:b.base+1,operation:b.operation};
    }
    return Response.json(cloud);
  });
  vi.stubGlobal('fetch',api);
  await flush(a.owner);
  expect(cloud.value).toEqual(value);
  save(a,null); await sync(a);
  expect(cloud.value).toBeNull();
  vi.stubGlobal('localStorage',tablet);
  await sync(a);
  expect(stateOf(a).value).toBeNull();
  online=false;
  save(a,value); await sync(a);
  expect(stateOf(a).status).toBe('waiting');
  cloud={revision:3,operation:'other',value:{...value,text:'new report'}};
  online=true;
  await sync(a);
  expect(stateOf(a).status).toBe('conflict');
  resolve(a,false);await sync(a);
  expect(stateOf(a).value?.text).toBe('new report');
  const calls=api.mock.calls.length;
  save({...a,demo:true},value);
  save({...a,owner:'passcode'},value);
  expect(api.mock.calls.length).toBe(calls);
});
