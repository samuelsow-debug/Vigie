import { useEffect, useRef, useState } from 'react';
import { createRecording, details, recent, stopRecording, transcript, type Meeting, type Page, type Recording } from './upmeetApi';

type Action='connect'|'list'|'meeting'|'create'|'stop'|'transcript'|'poll';
export function useUpmeet(active:boolean) {
  const [shown,show]=useState(()=>new URLSearchParams(location.search).get('source')==='upmeet');
  const [list,setList]=useState<Page>();
  const [selected,select]=useState<Meeting>();
  const [text,preview]=useState('');
  const [error,message]=useState('');
  const [job,busy]=useState<Action>();
  const key=useRef('');
  const request=useRef<AbortController|null>(null);
  function disconnect() {
    request.current?.abort(); request.current=null;
    key.current=''; setList(undefined); select(undefined); message(''); preview(''); busy(undefined);
  }
  useEffect(()=>{
    if (!active) disconnect();
    window.addEventListener('pagehide',disconnect);
    return ()=>{window.removeEventListener('pagehide',disconnect);request.current?.abort();};
  },[active]);
  function hideMeeting() {
    request.current?.abort(); request.current=null;
    message(''); busy(undefined); select(undefined); preview('');
  }
  async function run<T>(action:Action,task:(signal:AbortSignal)=>Promise<T>,done:(value:T)=>void) {
    if (!active || request.current) return;
    const ctrl=new AbortController();
    request.current=ctrl; busy(action); message('');
    try {
      const result=await task(ctrl.signal);
      if (!ctrl.signal.aborted) done(result);
    } catch(e) {
      if (!ctrl.signal.aborted) message(e instanceof Error?e.message:'network');
    } finally {
      if (request.current===ctrl) {request.current=null;busy(undefined);}
    }
  }
  function getMeeting(id:number,poll=false) {
    return run(poll?'poll':'meeting',signal=>details(key.current,id,signal),item=>{
      select(item);
      setList(last=>last&&{...last,meetings:last.meetings.map(m=>m.id===id?{...item,summary:''}:m)});
    });
  }
  const tracking=!!selected && !['finished','failed'].includes(selected.status);
  const live=selected?.status==='in_progress'||selected?.status==='pending';
  useEffect(()=>{
    if (!active || !selected || !tracking || error || job) return;
    const timer=window.setTimeout(()=>void getMeeting(selected.id,true),selected.status==='in_progress'?30000:15000);
    return ()=>window.clearTimeout(timer);
  },[active,selected,tracking,error,job]);
  function load(page=1) {
    return run('list',signal=>recent(key.current,page,signal),page=>{setList(page);preview('');select(undefined);});
  }
  return {shown,show,list,selected,text,job,error,tracking,live,load,disconnect,getMeeting,
    connect:(token:string)=>run('connect',signal=>recent(token,1,signal),page=>{key.current=token;setList(page);}),
    create:(record:Recording)=>run('create',signal=>createRecording(key.current,record,signal),item=>{
      preview('');select(item);setList(last=>last&&{...last,meetings:[{...item,summary:''},...last.meetings.filter(m=>m.id!==item.id)]});
    }),
    back:()=>{hideMeeting();void load();},
    clearSelection:()=>{if (!tracking && !job) hideMeeting();},
    getText:()=>selected && run('transcript',signal=>transcript(key.current,selected.id,signal),preview),
    stop:()=>selected && live && run('stop',signal=>stopRecording(key.current,selected.id,signal),()=>{
      select({...selected,status:'pending_processing'});
    }),
  };
}
