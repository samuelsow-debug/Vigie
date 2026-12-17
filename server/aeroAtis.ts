import type { BrowserContext } from 'playwright-core';
import { parseAtis } from '../shared/atis';
import type { AtisBulletin } from '../shared/types';
import { origin, withAeroBrowser } from './aeroBrowser';
import { mapLimit } from './http';
import { makeAtis } from './handlers';

// Only navigate to station pages in the NC-AeroView directory. Some have no current ATIS.
const listed = new Set((
  'CYAM CYBW CYCD CYEG CYFB CYFC CYHC CYHM CYHU CYHZ CYKF CYLW CYMM CYMX CYNJ CYOO CYOW CYPK CYQB CYQF ' +
  'CYQG CYQM CYQR CYQT CYQX CYRC CYSB CYTZ CYUL CYVR CYWG CYWH CYXE CYXS CYXU CYXX CYXY CYYB CYYC CYYJ CYYT CYYZ CYZF CZBB CZVL'
).split(' '));

export function fromAeroDisplay(icao:string, text:string, now:Date):AtisBulletin|null {
  const page=text.replace(/\u00a0/g,' ');
  if (!listed.has(icao) || !new RegExp('(?:^|\\n)NC-Aeroview - '+icao+'\\s*\\n').test(page) || !page.includes('\n'+icao+' - ')) return null;
  const sections=page.split(/\nATIS Message\s*\n/);
  if (sections.length!==2) return null;
  const match=/^\s*Last Updated\s+(\d{4}-\d\d-\d\d \d\d:\d\dZ)\s+([\s\S]{1,12000}?)\nRunway\s*\n/.exec(sections[1]);
  if (!match) return null;
  const raw=match[2].trim().replace(/\nMAP\s+WIND$/,'').replace(/\s+/g,' ');
  if (!/^C[A-Z]{3}\s+(?:(?:ARR|ARRIVAL)\s+)?(?:D-?)?ATIS\s+[A-Z]\s+(?:[01]\d|2[0-3])[0-5]\dZ\b/.test(raw)) return null;
  if ((raw.match(/\b(?:D-?)?ATIS\b/g) ?? []).length !== 1) return null;
  const stamp=match[1].replace(' ','T').replace('Z',':00.000Z');
  const update=new Date(stamp);
  if (!Number.isFinite(+update) || update.toISOString()!==stamp || +update > +now+60000) return null;
  // The website update supplies the date only. Never substitute its clock for the ATIS issue time.
  const b=parseAtis(raw,{ station:icao, source:'aeroview', ref:update, retrievedAt:now.toISOString() });
  if (!b.letter || b.headerStation!==icao || !b.broadcastTime || b.kind==='DEP' ||
      Date.parse(b.broadcastTime)>Math.min(+now,+update)+60000) return null;
  return b;
}

async function readPage(context:BrowserContext,id:string) {
  const page=await context.newPage();
  try {
    const response=await page.goto(origin+'/en/workspace/aeroview/'+id,{waitUntil:'commit',timeout:9000});
    if (!response?.ok() || new URL(page.url()).origin!==origin) return null;
    // The heading, time and bulletin can share one container. Wait for the displayed
    // text and table together, independent of the site's element nesting.
    const ready=await page.waitForFunction(icao=>{
      const text=document.body?.innerText ?? '';
      return text.includes(icao+' - ') && text.includes('ATIS Message') && /\bATIS\s+[A-Z]\s+\d{4}Z\b/.test(text)
        && /\nRunway\s*\n/.test(text) ? text : '';
    },id,{polling:150,timeout:11500});
    return fromAeroDisplay(id,await ready.jsonValue(),new Date());
  } finally { await page.close().catch(()=>{}); }
}

// Deduplicate per station without retaining a browser between requests. A busy or slow station
// must not suppress other airports or interfere with the independent serial ARINC connection.
const cache = new Map<string,{ at:number; value:AtisBulletin|null }>();
let active:Promise<void>|undefined;
export async function readAeroAtis(ids:string[]) {
  const now=Date.now();
  const needed=ids.filter(id=>listed.has(id) && now-(cache.get(id)?.at ?? 0) >= 60000);
  if (needed.length && !active) {
    const collected = new Map<string,AtisBulletin|null>();
    active=withAeroBrowser(async context=>{
      await mapLimit(needed,5,async id=>{collected.set(id,await readPage(context,id).catch(()=>null));});
    },true).catch(()=>{}).finally(()=>{
      for (const id of needed) cache.set(id,{at:now,value:collected.get(id) ?? null});
      active=undefined;
    });
  }
  if (needed.length) await active;
  return Object.fromEntries(ids.map(id=>{
    const entry=cache.get(id);
    return [id,entry && Date.now()-entry.at<90000 ? entry.value : null];
  }));
}

export const handleAtis = makeAtis(readAeroAtis);
