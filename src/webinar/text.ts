import { webinarLimit } from '../../shared/webinar';

export function cleanTranscript(text:string) {
  const lines=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n');
  const timestamp=/^\s*(?:\d+:)?\d{2}:\d{2}[.,]\d{3}\s*-->\s*/;
  if (!lines.some(x=>timestamp.test(x))) return text.trim();
  const cues:string[]=[];
  for (let i=0;i<lines.length;i++) {
    const line=lines[i].trim();
    if (!line || /^WEBVTT\b/.test(line) || timestamp.test(line) || timestamp.test(lines[i+1]||'')) continue;
    const cue=line.replace(/<v\s+([^>]+)>/gi,'$1 · ').replace(/<[^>]+>/g,'')
      .replace(/&amp;/g,'&').replace(/&gt;/g,'>').replace(/&lt;/g,'<').trim();
    if (cue && cues.at(-1)!==cue) cues.push(cue);
  }
  return cues.join('\n');
}

export async function readText(file:File) {
  if (file.size>12*1024*1024) throw Error('long');
  let text:string;
  if (/\.docx$/i.test(file.name)) {
    const {default:Zip}=await import('jszip');
    const zip=await Zip.loadAsync(file);
    const entry=zip.file('word/document.xml');
    if (!entry) throw Error('file');
    const xml=await entry.async('string');
    if (xml.length>16_000_000 || /<!DOCTYPE/i.test(xml)) throw Error('file');
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    text=Array.from(doc.getElementsByTagNameNS('*','p'),p=>
      Array.from(p.getElementsByTagNameNS('*','t'),x=>x.textContent).join('')).join('\n');
  } else text=await file.text();
  if (!text.trim() || text.includes('\0')) throw Error('file');
  const clean=cleanTranscript(text);
  if (clean.length>webinarLimit) throw Error('long');
  if (!clean) throw Error('file');
  return clean;
}

export function saveText(text:string,eml=false) {
  const body=eml?['X-Unsent: 1','Subject: NOC Planning Webinar','MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: 8bit','',text.replace(/\r?\n/g,'\r\n')].join('\r\n'):text;
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([body],{type:eml?'message/rfc822':'text/plain;charset=utf-8'}));
  link.download='NOC-Webinar-'+new Date().toISOString().slice(0,10)+(eml?'.eml':'.txt');
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),2000);
}
