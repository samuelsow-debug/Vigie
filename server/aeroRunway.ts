import { aidNames, feet, runwayId, type AidState, type EndAids, type EndRvr } from '../shared/airfield';
import { aeroEnds } from '../shared/aeroStations';

type Badge = { label: string; color: string };
type RunwayDisplay = {
  airport: string;
  updated: string;
  headers: string[];
  legend: Badge[];
  rows: { cells: string[]; badges: Badge[] }[];
};

// Runs inside the same rendered page as the wind reader. Read the displayed table
// once, before switching field tabs. No accounts, application internals or hidden APIs.
export function captureRunwayDisplay(): RunwayDisplay | null {
  const text = document.body.innerText.replace(/\u00a0/g,' ');
  const airport = text.match(/(?:^|\n)NC-Aeroview - (C[A-Z]{3})\s*\n/)?.[1];
  const stamps = [...text.matchAll(/Altimeter and Runway Data Last Updated at\s*(\d{4}-\d\d-\d\d \d\d:\d\dZ)\b/g)];
  if (!airport || !text.includes('\n'+airport+' - ') || stamps.length !== 1) return null;
  const tables = Array.from(document.querySelectorAll('table')).filter(t=>
    t.getBoundingClientRect().width>0 && t.rows[0]?.cells[0]?.innerText.trim()==='Runway');
  if (tables.length!==1) return null;
  const [head,...body]=Array.from(tables[0].rows);
  const headers=Array.from(head.cells,c=>c.innerText.trim().replace(/\s+/g,' '));
  const status=headers.indexOf('NAVAID Status');
  const legend: Badge[]=[];
  for (const el of document.querySelectorAll<HTMLElement>('div,span')) {
    if (el.childElementCount || !/^(Operational|Not in Use|Not Applicable|Unknown)$/i.test(el.textContent?.trim()??'')) continue;
    if (!el.parentElement || el.closest('table') || !el.getBoundingClientRect().width) continue;
    legend.push({label:el.innerText.trim(),color:getComputedStyle(el.parentElement).backgroundColor});
  }
  const rows: RunwayDisplay['rows']=[];
  for (const row of body) {
    if (!row.getBoundingClientRect().width || Array.from(row.cells).some(c=>c.colSpan!==1 || c.rowSpan!==1)) continue;
    const cells=Array.from(row.cells,(c,i)=>/^(Runway|RVR [ABC])$/.test(headers[i]) ? c.innerText.trim() : '');
    const badges: Badge[]=[];
    const cell=row.cells[status];
    if (cell) for (const el of cell.querySelectorAll<HTMLElement>('div,span')) {
      if (el.childElementCount || !el.parentElement || !el.getBoundingClientRect().width) continue;
      const label=el.innerText.trim();
      if (/^(LOC|GP|DME)$/.test(label)) badges.push({label,color:getComputedStyle(el.parentElement).backgroundColor});
    }
    rows.push({cells,badges});
  }
  return {airport,updated:stamps[0][1],headers,legend,rows};
}

// Use the local legend, never hard-coded colours. An unrecognised or ambiguous
// swatch cannot establish service. Missing equipment and unknown status differ.
function statusKey(legend:Badge[]) {
  const meanings=new Map<string,AidState>([
    ['operational','operational'],['not in use','notInUse'],
    ['not applicable','notApplicable'],['unknown','unknown'],
  ]);
  const key = new Map<string,AidState>();
  if (legend.length!==meanings.size) return key;
  const seen=new Set<string>();
  for (const badge of legend) {
    const label=badge.label.toLowerCase();
    const status=meanings.get(label);
    if (!status || seen.has(label) || !/^rgb\(\d+, \d+, \d+\)$/.test(badge.color) || key.has(badge.color)) {
      key.clear();
      return key;
    }
    seen.add(label);
    key.set(badge.color,status);
  }
  return key;
}

export function runwayFromDisplay(icao:string, frame:RunwayDisplay|null, now:number) {
  const result:{rvr:EndRvr[];aids:EndAids[]}={rvr:[],aids:[]};
  const known=aeroEnds(icao);
  if (!frame || frame.airport!==icao || !known.length) return result;
  const {updated,headers,rows,legend}=frame;
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\dZ$/.test(updated) || headers[0]!=='Runway' || rows.length>32) return result;
  const observedAt=updated.slice(0,-1).replace(' ','T')+':00Z';
  const ts=Date.parse(observedAt);
  if (!Number.isFinite(ts) || ts>now+30000 || new Date(ts).toISOString()!==observedAt.slice(0,-1)+'.000Z') return result;
  const key=statusKey(legend);
  const index=(name:string)=>headers.indexOf(name)===headers.lastIndexOf(name) ? headers.indexOf(name) : -1;
  const channels=['RVR A','RVR B','RVR C'].map(index);
  for (const row of rows) {
    const runway=row.cells[0];
    if (!known.includes(runway) || !runwayId.test(runway) || row.cells.length!==headers.length || rows.filter(r=>r.cells[0]===runway).length!==1) continue;
    const ft=channels.map(i=>{
      if (i<0) return null;
      try { return feet(row.cells[i]); } catch { return null; }
    }) as EndRvr['ft'];
    if (ft.some(Boolean)) result.rvr.push({runway,observedAt,ft});
    if (index('NAVAID Status')<0) continue;
    const status: EndAids['status']={};
    for (const aid of aidNames) {
      const badges=row.badges.filter(b=>b.label===aid);
      if (badges.length) status[aid]=badges.length===1 ? key.get(badges[0].color) ?? 'unknown' : 'unknown';
    }
    if (Object.keys(status).length) result.aids.push({runway,observedAt,status});
  }
  return result;
}
