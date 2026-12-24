import { useState, useLayoutEffect } from 'react';
import { authState } from '../auth';
import { useLive } from '../store';
import { decodeSnapshot, slot, stamp, windowText, type BriefKind, type Snapshot } from '../savedBriefing';

const changed='vigie:briefing-change';
const temporary=new Map<string,Snapshot>();
useLive.subscribe((state)=>{if(state.ui.authRequired) temporary.clear();});

function read(key:string) {
  const fallback=temporary.get(key);
  if (fallback) return {key,value:fallback,issue:'save'};
  try { return {key,value:decodeSnapshot(localStorage.getItem(key)),issue:''}; }
  catch { return {key,value:null,issue:'read'}; }
}

export function useSavedBriefing(kind:BriefKind,icao:string,demo:boolean) {
  const locked=useLive(s=>s.ui.authRequired);
  const [owner,setOwner]=useState<string|null>(null);
  const [retry,setRetry]=useState(0);
  useLayoutEffect(()=>{
    setOwner(null);
    if(locked) return;
    let active=true;
    void authState().then(a=>{
      if(!active) return;
      if(a?.ok) setOwner(a.user ? 'user:'+a.user.name : a.required ? 'passcode':'local');
      else if(a?.required) useLive.getState().setUi({authRequired:true});
      else setOwner('');
    });
    return ()=>{active=false;};
  },[locked,retry]);
  const key=!locked && owner ? slot(owner,demo,kind,icao) : '';
  const [state,setState]=useState<ReturnType<typeof read>|null>(null);
  useLayoutEffect(()=>{
    if(!key) {setState(null);return;}
    const reload=()=>setState(read(key));
    const external=(e:StorageEvent)=>{
      if(e.key===key || e.key===null) {temporary.delete(key);reload();}
    };
    const local=(e:Event)=>{if((e as CustomEvent).detail===key) reload();};
    reload();
    window.addEventListener('storage',external);
    window.addEventListener(changed,local);
    return ()=>{window.removeEventListener('storage',external);window.removeEventListener(changed,local);};
  },[key]);
  function write(b:Snapshot|null) {
    if(!key || useLive.getState().ui.authRequired) return;
    if(b && (!b.done || !b.text.trim())) return;
    try {
      if(b) localStorage.setItem(key,JSON.stringify(b));
      else localStorage.removeItem(key);
      temporary.delete(key);
    } catch {
      if(!b) {setState({...read(key),issue:'clear'});return;}
      temporary.set(key,b);
    }
    window.dispatchEvent(new CustomEvent(changed,{detail:key}));
  }
  return {key, value:state?.key===key ? state.value:null, save:write, clear:()=>write(null),
    issue:owner===''?'auth':state?.key===key ? state.issue:'',retry:()=>setRetry(n=>n+1)};
}

export function SavedStatus({store,fr,stale}:{store:ReturnType<typeof useSavedBriefing>;fr:boolean;stale:boolean}) {
  const {value:b,issue}=store;
  return <>
    {b && <p className="small" data-saved-period>
      <strong>{fr?'Généré':'Generated'} {stamp(Date.parse(b.at))}</strong> · {windowText(b)}
      {stale && <span className="src-warn"> · {fr?'Données ou période différentes. Réécrire pour actualiser.':'Data or period changed. Rewrite to update.'}</span>}
    </p>}
    {issue && <p role="alert" className="src-warn">
      {issue==='clear' ? (fr?'Effacement impossible.':'Could not clear the saved briefing.') :
       issue==='save' ? (fr?'Stockage indisponible. Conservé dans cet onglet seulement.':'Storage unavailable. This version is kept in this tab only.') :
       (fr?'Lecture du breffage enregistré impossible.':'Could not load the saved briefing.')}
      {issue==='auth' && <button className="btn btn-sm" onClick={store.retry}>{fr?'Réessayer':'Retry'}</button>}
    </p>}
  </>;
}
