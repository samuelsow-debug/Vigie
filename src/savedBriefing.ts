import type { AIProvider } from './store';

export type BriefKind = 'wx' | 'capacity';
export interface Snapshot {
  text: string; model: string; at: string; provider: AIProvider;
  from: number; to: number; sig: string; tmiSig?: string;
  sources: Array<{ k:string; label:string; ok:boolean; note?:string }>;
  done: boolean;
}

// Only the generated output and its display metadata are saved, never the request.
export function slot(owner:string, demo:boolean, kind:BriefKind, icao:string) {
  return 'vigie.brief.v1.'+JSON.stringify([owner,demo,kind,icao]);
}
export function signature(data:unknown) {
  const s = JSON.stringify(data);
  let h = 5381;
  for (let i=0;i<s.length;i++) h=((h<<5)+h+s.charCodeAt(i))|0;
  return (h>>>0).toString(36);
}
export function decodeSnapshot(raw:string|null): Snapshot|null {
  if (!raw) return null;
  try {
    const b=JSON.parse(raw);
    return b?.done===true && typeof b.text==='string' && b.text.trim() &&
      typeof b.at==='string' && Number.isFinite(Date.parse(b.at)) &&
      Number.isFinite(b.from) && Number.isFinite(b.to) && b.to>b.from &&
      typeof b.model==='string' && typeof b.sig==='string' &&
      ['openai','claude'].includes(b.provider) && Array.isArray(b.sources) &&
      b.sources.every((s:Snapshot['sources'][number])=>s && typeof s.label==='string' &&
        typeof s.ok==='boolean' && (!s.note || typeof s.note==='string')) ? b : null;
  } catch { return null; }
}
export function stamp(ms:number) {
  return new Date(ms).toISOString().slice(0,16).replace('T',' ')+'Z';
}
export const windowText = (b:Snapshot)=>stamp(b.from)+' – '+stamp(b.to);
