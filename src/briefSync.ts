import { decodeSnapshot, slot, type BriefKind, type Snapshot } from './savedBriefing';
import { useLive } from './store';

type Version = {revision:number;value:Snapshot|null; operation:string};
type Copy = Version & {pending?:boolean; legacy?:boolean};
type Status = 'local'|'syncing'|'synced'|'waiting'|'conflict'|'account';
export type Address = {owner:string; demo:boolean; kind:BriefKind; icao:string};
const volatile = new Map<string,Copy>();
const status = new Map<string,Status>();
const conflicts = new Map<string,Version>();
const active = new Map<string,Promise<void>>();
const changed='vigie:briefing-change';
const notify=(key:string)=>window.dispatchEvent(new CustomEvent(changed,{detail:key}));
const keyOf=(a:Address)=>slot(a.owner,a.demo,a.kind,a.icao);
const syncable=(a:Address)=>!a.demo && a.owner.startsWith('user:');
const empty=():Copy=>({revision:0,value:null,operation:''});
let session=0;
useLive.subscribe((s,p)=>{
  if(s.ui.authRequired && !p.ui.authRequired){
    session++; volatile.clear();status.clear();conflicts.clear();active.clear();
  }
});

function valid(v:Version) {
  return v && Number.isSafeInteger(v.revision) && v.revision>=0 && typeof v.operation==='string' &&
    (v.value===null || !!decodeSnapshot(JSON.stringify(v.value)));
}
function read(key:string):Copy {
  const tmp=volatile.get(key);
  if(tmp) return tmp;
  const raw=localStorage.getItem(key);
  if(!raw) return empty();
  const current=JSON.parse(raw);
  if(valid(current)) return current;
  const old=decodeSnapshot(raw);
  return old ? {...empty(),value:old,legacy:true} : empty();
}
function write(key:string,c:Copy) {
  try {
    localStorage.setItem(key,JSON.stringify(c));
    volatile.delete(key);
  } catch {volatile.set(key,c);}
}
export function stateOf(a:Address) {
  const key=keyOf(a);
  let issue='',value:Snapshot|null=null;
  try {value=read(key).value; if(volatile.has(key)) issue='save';} catch {issue='read';}
  return {key,value,issue,status:status.get(key) ?? (syncable(a)?'syncing':'local') as Status};
}
export function listen(a:Address,refresh:()=>void) {
  const key=keyOf(a);
  const external=(e:StorageEvent)=>{
    if(e.key!==null && e.key!==key) return;
    volatile.delete(key);conflicts.delete(key);status.delete(key);refresh();
    void sync(a);
  };
  const local=(e:Event)=>{if((e as CustomEvent).detail===key) refresh();};
  window.addEventListener('storage',external);
  window.addEventListener(changed,local);
  return ()=>{window.removeEventListener('storage',external);window.removeEventListener(changed,local);};
}

async function exchange(a:Address,c:Copy):Promise<Version> {
  const command=c.pending ? {action:'write',base:c.revision,operation:c.operation,value:c.value} : {action:'read'};
  const r=await fetch('/api/wx?what=saved-briefing',{method:'POST',credentials:'same-origin',
    cache:'no-store',headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(20000),
    body:JSON.stringify({owner:a.owner,kind:a.kind,icao:a.icao,...command})});
  if(r.status===401) useLive.getState().setUi({authRequired:true});
  if(r.status===403) throw Error('account');
  if(!r.ok && r.status!==409) throw Error('sync');
  const result=await r.json();
  if(!valid(result)) throw Error('response');
  return result;
}

async function roundTrip(a:Address,key:string,epoch:number) {
  const current=()=>epoch===session && !useLive.getState().ui.authRequired;
  try {
    while(current()) {
      const sent=read(key);
      const remote=await exchange(a,sent);
      if(!current()) return;
      const latest=read(key);
      if(latest.operation!==sent.operation || latest.revision!==sent.revision) {
        // A second local action arrived while the first write was being acknowledged.
        if(latest.pending && sent.pending && remote.operation===sent.operation && latest.revision===sent.revision)
          write(key,{...latest,revision:remote.revision});
        continue;
      }
      if(remote.revision<sent.revision) throw Error('outdated');
      if(sent.legacy && sent.value && !remote.revision) {
        write(key,{revision:0,value:sent.value,operation:crypto.randomUUID(),pending:true});
        continue;
      }
      if((sent.pending && remote.operation!==sent.operation) ||
        (sent.legacy && sent.value && remote.value && Date.parse(sent.value.at)>Date.parse(remote.value.at))) {
        conflicts.set(key,remote);status.set(key,'conflict');return;
      }
      conflicts.delete(key);
      if(sent.legacy || sent.pending || remote.revision!==sent.revision || volatile.has(key)) write(key,remote);
      status.set(key,'synced');
      return;
    }
  } catch(e) {
    if(current()) status.set(key,e instanceof Error && e.message==='account'?'account':'waiting');
  } finally {if(current()) notify(key);}
}

export function sync(a:Address) {
  const key=keyOf(a);
  if(!syncable(a) || useLive.getState().ui.authRequired || conflicts.has(key)) return;
  const task=active.get(key);
  if(task) return task;
  const run=roundTrip(a,key,session).finally(()=>{if(active.get(key)===run) active.delete(key);});
  active.set(key,run);
  return run;
}
export function save(a:Address,value:Snapshot|null) {
  if(useLive.getState().ui.authRequired || (value && !decodeSnapshot(JSON.stringify(value)))) return;
  const key=keyOf(a);
  let revision=0;
  try { revision=read(key).revision; } catch { /* storage blocked */ }
  if(syncable(a)) {
    write(key,{revision,value,operation:crypto.randomUUID(),pending:true});
    if(!conflicts.has(key)) status.set(key,'syncing');
  } else write(key,{...empty(),value});
  notify(key);
  void sync(a);
}
export function resolve(a:Address,local:boolean) {
  const key=keyOf(a),other=conflicts.get(key);
  if(!other || useLive.getState().ui.authRequired) return;
  const mine=read(key);
  conflicts.delete(key);
  write(key,other);
  if(local) save(a,mine.value);
  else {status.set(key,'synced');notify(key);void sync(a);}
}

// On sign-in or reconnect, publish pending changes even if a different airport is open.
export async function flush(owner:string) {
  const epoch=session;
  try {
    const keys=Object.keys(localStorage).filter(k=>k.startsWith('vigie.brief.v1.['));
    for(const key of keys) {
      if(epoch!==session || useLive.getState().ui.authRequired) return;
      const [account,demo,kind,icao]=JSON.parse(key.slice('vigie.brief.v1.'.length));
      if(account!==owner || demo!==false || !['wx','capacity'].includes(kind) || !/^[A-Z0-9]{4}$/.test(icao)) continue;
      const c=read(key);
      if(c.pending || c.legacy) await sync({owner,demo,kind,icao});
    }
  } catch { /* Individual slots report storage failures in their panels. */ }
}
