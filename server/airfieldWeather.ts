// Read the displayed observations only on the protected production site or designated preview.
// Ordinary weather and any explicitly configured provider use the standard handler.
import type { BrowserContext, Page } from 'playwright-core';
import { handleWx as standardWx } from './handlers';
import { env, guard, json, parseIds } from './http';
import { captureRunwayDisplay, runwayFromDisplay } from './aeroRunway';
import { aeroStations, windFromDisplay } from './aeroWind';
import type { FieldReport, FieldResponse } from '../shared/airfield';

import { origin, withAeroBrowser } from './aeroBrowser';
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
    if (icao===name || frame.selection.includes(name.toUpperCase())) {
      const wind=windFromDisplay(icao,name,frame.text,frame.columns,Date.now());
      if (wind) return wind;
    }
    if (attempt<3) await new Promise(resolve=>setTimeout(resolve,180));
  }
  return null;
}

export async function readAirport(context:BrowserContext, icao:string):Promise<FieldReport|null> {
  const stations=aeroStations(icao);
  if (!stations.length) return null;
  const page=await context.newPage();
  const report:FieldReport={icao,winds:[],rvr:[],aids:[]};
  try {
    page.setDefaultTimeout(1800);
    const res=await page.goto(origin+'/en/workspace/aeroview/'+icao,{waitUntil:'domcontentloaded',timeout:11000});
    if (!res?.ok() || new URL(page.url()).origin!==origin) return null;
    await page.getByRole('row').nth(1).waitFor({state:'visible',timeout:11000});
    // The runway clock is independent of the field wind. A failure in one
    // display must not remove valid data from the other.
    const frame=await page.evaluate(captureRunwayDisplay).catch(()=>null);
    Object.assign(report,runwayFromDisplay(icao,frame,Date.now()));
    for (const station of stations) {
      const wind=await readStation(page,icao,station).catch(()=>null);
      if (wind) report.winds.push(wind);
    }
  } catch { /* missing or delayed observations remain unavailable */ }
  finally { await page.close().catch(()=>{}); }
  return report.winds.length || report.rvr.length || report.aids.length ? report : null;
}

async function collect(ids:string[]) {
  const airports:FieldResponse['airports']={};
  await withAeroBrowser(async context=>{
    await Promise.all(ids.map(async id=>{ airports[id]=await readAirport(context,id).catch(()=>null); }));
  });
  return airports;
}

// Share concurrent reads even for overlapping airport selections. No background job or
// continuing browser session after the request. Refresh clicks respect the same minimum TTL.
let active:Promise<void>|undefined;
const reports=new Map<string,{at:number,report:FieldReport|null}>();
async function getObservations(ids:string[]) {
  const now=Date.now();
  const needed=ids.filter(id=>now-(reports.get(id)?.at??0)>=50000);
  if (needed.length && !active) {
    active=collect(needed).then(data=>{
      for (const id of needed) reports.set(id,{at:now,report:data[id]??null});
    }).catch(()=>{
      for (const id of needed) reports.set(id,{at:now,report:null});
      console.warn('AeroView airfield display unavailable');
    }).finally(()=>{active=undefined;});
  }
  if (needed.length) await active;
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
