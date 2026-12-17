// Read the displayed observations only on the protected production site or designated preview.
// Ordinary weather and any explicitly configured provider use the standard handler.
import type { Page } from 'playwright-core';
import { handleWx as standardWx } from './handlers';
import { env, guard, json, parseIds } from './http';
import { captureRunwayDisplay, runwayFromDisplay } from './aeroRunway';
import { windFromDisplay } from './aeroWind';
import { aeroStations, fieldAirports } from '../shared/aeroStations';
import type { FieldReport, FieldResponse } from '../shared/airfield';

import { readAeroStations } from './aeroBrowser';
import { permittedSite } from './aeroAccess';

export const useAeroView = (url:URL) => !env('VIGIE_AIRFIELD_URL') && permittedSite(url);

async function readStation(page:Page, icao:string, name:string) {
  const tab = page.getByRole('tab',{ name:name.toUpperCase(), exact:true });
  if (icao!==name && await tab.getAttribute('aria-selected')!=='true') await tab.click();
  // Capture the selected tab, the displayed observation and the two wind columns atomically.
  // Only normalized wind values ever leave this function. Never interrogate private endpoints.
  for (let attempt=0;attempt<4;attempt++) {
    const frame = await page.evaluate(() => {
      const text = document.body.innerText;
      const selection=Array.from(document.querySelectorAll<HTMLElement>('[role=tab][aria-selected=true]')).map(el=>el.innerText.trim());
      const columns=Array.from(document.querySelectorAll<HTMLTableRowElement>('table tr')).map(r=>
        Array.from(r.cells).slice(0,3).map(c=>c.innerText.trim().replace(/\s+/g,' ')));
      return {text,selection,columns};
    });
    if (icao===name ? !frame.selection.length : frame.selection.includes(name.toUpperCase())) {
      const wind=windFromDisplay(icao,name,frame.text,frame.columns,Date.now());
      if (wind) return wind;
    }
    if (attempt<3) await new Promise(resolve=>setTimeout(resolve,180));
  }
  return null;
}

async function readAirport(page:Page, icao:string):Promise<FieldReport|null> {
  const stations=aeroStations(icao);
  if (!stations.length) return null;
  // Capture the independent runway table before switching any wind station tabs.
  const frame=await page.evaluate(captureRunwayDisplay).catch(()=>null);
  const report:FieldReport={icao,winds:[],...runwayFromDisplay(icao,frame,Date.now())};
  for (const station of stations) {
    const wind=await readStation(page,icao,station).catch(()=>null);
    if (wind) report.winds.push(wind);
  }
  return report.winds.length || report.rvr.length || report.aids.length ? report : null;
}

// A demand request for four hubs can overlap an eight-airport weather refresh.
// Join existing work by station and start a read only for the uncovered airports.
const active=new Map<string,Promise<void>>();
const reports=new Map<string,{at:number,report:FieldReport|null}>();
async function getObservations(ids:string[]) {
  const now=Date.now();
  const needed=fieldAirports.filter(id=>ids.includes(id) && !active.has(id) && now-(reports.get(id)?.at??0)>=50000);
  if (needed.length) {
    const batch=readAeroStations(needed,readAirport).then(data=>{
      for (const id of needed) reports.set(id,{at:now,report:data.get(id)??null});
    }).catch(()=>{
      for (const id of needed) reports.set(id,{at:now,report:null});
      console.warn('AeroView airfield display unavailable');
    }).finally(()=>{for (const id of needed) active.delete(id);});
    for(const id of needed) active.set(id,batch);
  }
  await Promise.all(ids.map(id=>active.get(id)));
  return Object.fromEntries(ids.map(id=>{
    const hit=reports.get(id);
    return [id,hit && Date.now()-hit.at<78000 ? hit.report : null];
  }));
}

export async function handleWx(req:Request) {
  const url=new URL(req.url);
  if (url.searchParams.get('what')!=='airfield' || !useAeroView(url)) return standardWx(req);
  const denied=await guard(req);
  if (denied) return denied;
  const ids=parseIds(url).filter(id=>aeroStations(id).length);
  const airports=await getObservations(ids);
  return json({configured:ids.length>0,aeroView:true,airports} satisfies FieldResponse);
}
