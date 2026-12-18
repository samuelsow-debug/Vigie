import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useUpmeet } from './useUpmeet';
import { useLive } from '../store';
import { aiHeaders, useAIProvider, type AIProvider } from '../ai';
import type { WebinarDraft } from '../../shared/webinar';
import { initial, transcribe, type Input, type Progress } from './audio';
import { cleanTranscript, readText } from './text';

function useSession(active:boolean) {
  const up=useUpmeet(active);
  const provider=useAIProvider();
  const [draftProvider,markProvider]=useState<AIProvider>();
  const [recap,isRecap]=useState(false);
  const [source,setSource]=useState('');
  const [notes,setNotes]=useState('');
  const [draft,setDraft]=useState<WebinarDraft>();
  const [original,remember]=useState('');
  const [body,edit]=useState('');
  const [language,chooseLanguage]=useState('english');
  const [error,report]=useState('');
  const [job,busy]=useState<''|'file'|'text'|'mic'|'tab'|'email'>('');
  const [progress,update]=useState<Progress>(initial);
  const control=useRef<{cancel:AbortController;stop:AbortController}|null>(null);
  const input=[cleanTranscript(source),notes.trim()].filter(Boolean).join('\n\n');
  const cancel=()=>{
    control.current?.cancel.abort(); control.current=null; busy('');
  };
  function clear() {
    cancel();up.clearSelection();isRecap(false);setSource('');setNotes('');edit('');remember('');setDraft(undefined);markProvider(undefined);report('');update(initial);
  }
  useEffect(()=>{
    if (!active) clear();
    window.addEventListener('pagehide',cancel);
    return ()=>{window.removeEventListener('pagehide',cancel);control.current?.cancel.abort();};
  },[active]);
  // Switching AI never interrupts an ongoing recording, transcription or Upmeet task.
  useEffect(()=>{
    if (job==='email') cancel();
    report(current=>current.startsWith('ai:')?'':current);
  },[provider]);
  async function start(item:Input|'email') {
    if (!active || control.current) return;
    const ctl={cancel:new AbortController(),stop:new AbortController()};
    control.current=ctl;
    const signal=ctl.cancel.signal;
    const kind=typeof item==='string'?item:/\.(txt|vtt|srt|docx|md)$/i.test(item.name)?'text':'file';
    busy(kind); report(''); update(initial);
    let added=false;
    const append=(text:string)=>{
      if (!signal.aborted && text) {
        added=true;
        setSource(last=>last?last+'\n'+text:text);
      }
    };
    try {
      if (item==='email') {
        const response=await fetch('/api/ocr?what=webinar',{method:'POST',signal,cache:'no-store',
          headers:{'content-type':'application/json',...aiHeaders(provider)},body:JSON.stringify({source:input})});
        signal.throwIfAborted();
        if (response.status===401) { useLive.getState().setUi({authRequired:true}); return; }
        if (!response.ok) throw Error(({413:'long',422:'empty'} as Record<number,string>)[response.status]||'ai:'+response.status);
        const result:WebinarDraft=await response.json();
        signal.throwIfAborted();
        if (!result.body || !result.evidence?.length) throw Error('draft');
        setDraft(result); markProvider(provider); isRecap(false); remember(input); edit(result.body);
      } else if (item instanceof File && kind==='text') append(await readText(item));
      else {
        await transcribe(item,language,signal,ctl.stop.signal,p=>{if (!signal.aborted) update(p);},append);
        if (!added && !signal.aborted) report('quiet');
      }
    } catch(e) {
      if (!signal.aborted) report(e instanceof Error?e.message:'file');
    } finally {
      if (control.current===ctl) { control.current=null; busy(''); }
    }
  }
  const useRecap=(text:string)=>{
    if (!text.trim() || control.current) return;
    report(''); setDraft(undefined); markProvider(undefined); remember(''); edit(text); isRecap(true);
  };
  return {up,recap,useRecap,source,setSource,notes,setNotes,input,draft,draftProvider,provider,body,edit,language,chooseLanguage,error,report,job,progress,
    start,cancel,stop:()=>control.current?.stop.abort(),clear,stale:!!draft && original!==input,
    live:job==='mic'||job==='tab'};
}
const Context=createContext<ReturnType<typeof useSession>|null>(null);
export function WebinarProvider({active,children}:{active:boolean;children:ReactNode}) {
  const session=useSession(active);
  return <Context.Provider value={session}>{children}</Context.Provider>;
}
export const useWebinar=()=>useContext(Context)!;
