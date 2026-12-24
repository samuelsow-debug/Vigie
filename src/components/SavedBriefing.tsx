import { useState, useLayoutEffect, useMemo } from 'react';
import { authState } from '../auth';
import { useLive } from '../store';
import { stamp, windowText, type BriefKind, type Snapshot } from '../savedBriefing';
import { stateOf, listen, save, sync, resolve } from '../briefSync';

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
  const address=useMemo(()=>!locked && owner ? {owner,demo,kind,icao}:null,[locked,owner,demo,kind,icao]);
  const [state,setState]=useState<ReturnType<typeof stateOf>|null>(null);
  useLayoutEffect(()=>{
    if(!address) {setState(null);return;}
    const refresh=()=>setState(stateOf(address));
    const pull=()=>{if(!document.hidden) void sync(address);};
    const stop=listen(address,refresh);
    refresh();pull();
    const interval=window.setInterval(pull,45000);
    window.addEventListener('online',pull);
    window.addEventListener('focus',pull);
    document.addEventListener('visibilitychange',pull);
    return ()=>{
      stop();window.clearInterval(interval);
      window.removeEventListener('online',pull);
      window.removeEventListener('focus',pull);
      document.removeEventListener('visibilitychange',pull);
    };
  },[address]);
  function write(value:Snapshot|null) {if(address) save(address,value);}
  return {key:state?.key ?? '', value:state?.value ?? null, save:write, clear:()=>write(null),
    status:state?.status, demo,
    resolve:(local:boolean)=>address && resolve(address,local),
    issue:owner===''?'auth':state?.issue ?? '',retry:()=>setRetry(n=>n+1)};
}

export function SavedStatus({store,fr,stale}:{store:ReturnType<typeof useSavedBriefing>;fr:boolean;stale:boolean}) {
  const {value:b,issue,status}=store;
  const l=(en:string,french:string)=>fr?french:en;
  return <>
    {!store.demo && status && <div className="small muted" data-brief-sync={status} role="status">
      {status==='synced' && b && l('Synced to your account','Synchronisé avec votre compte')}
      {status==='syncing' && l('Syncing…','Synchronisation…')}
      {status==='waiting' && <span className="src-warn">{l('Sync paused. Retrying automatically.','Synchronisation en attente. Nouvel essai automatique.')}</span>}
      {status==='local' && l('Device only. Sign in with the same personal account on both devices to sync.',
        'Sur cet appareil seulement. Utilisez le même compte personnel sur les deux appareils pour synchroniser.') }
      {status==='account' && <span className="src-warn">{l('Sync unavailable. Check your sign-in.','Synchronisation indisponible. Vérifiez votre connexion.')}</span>}
      {status==='conflict' && <>
        <span className="src-warn">{l('Another device changed this briefing. Choose which version to keep.',
          'Un autre appareil a modifié ce breffage. Choisissez la version à conserver.')}</span>{' '}
        <button className="btn btn-sm" onClick={()=>store.resolve(false)}>{l('Use account version','Utiliser la version du compte')}</button>{' '}
        <button className="btn btn-sm" onClick={()=>store.resolve(true)}>{b?l('Keep this device’s version','Garder la version locale'):l('Clear on both devices','Effacer sur les deux appareils')}</button>
      </>}
    </div>}
    {b && <p className="small" data-saved-period>
      <strong>{fr?'Généré':'Generated'} {stamp(Date.parse(b.at))}</strong> · {windowText(b)}
      {stale && <span className="src-warn"> · {fr?'Données ou période différentes. Réécrire pour actualiser.':'Data or period changed. Rewrite to update.'}</span>}
    </p>}
    {issue && <p role="alert" className="src-warn">
      {
       issue==='save' ? (fr?'Stockage indisponible. Conservé dans cet onglet seulement.':'Storage unavailable. This version is kept in this tab only.') :
       (fr?'Lecture du breffage enregistré impossible.':'Could not load the saved briefing.')}
      {issue==='auth' && <button className="btn btn-sm" onClick={store.retry}>{fr?'Réessayer':'Retry'}</button>}
    </p>}
  </>;
}
