import type { Page } from 'playwright-core';
import { parseAtis } from '../shared/atis';
import type { AtisBulletin } from '../shared/types';
import { origin, withAeroBrowser } from './aeroBrowser';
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

// Reuse the official directory navigation. An airport's heading can lag its data when
// changing stations, so require the URL, page title, station heading and ATIS to agree.
async function readPage(page:Page,id:string) {
  if (page.url()!=='about:blank') {
    const switched=await (async()=>{
      await page.locator('main a[href="/workspace/aeroview"]').first().click({timeout:2000});
      const link=page.getByRole('link',{name:id,exact:true});
      const href=await link.getAttribute('href',{timeout:2500});
      if (!href || new URL(href,origin).href!==origin+'/en/workspace/aeroview/'+id) return false;
      await link.click({timeout:2000});
      return true;
    })().catch(()=>false);
    if (!switched) return direct(page,id);
  } else return direct(page,id);
  return readStation(page,id);
}

async function direct(page:Page,id:string) {
  const response=await page.goto(origin+'/en/workspace/aeroview/'+id,{waitUntil:'domcontentloaded',timeout:10000});
  if (!response?.ok() || new URL(page.url()).origin!==origin) return null;
  return readStation(page,id);
}
async function readStation(page:Page,id:string) {
  await page.getByText('NC-Aeroview - '+id,{exact:true}).first().waitFor({state:'visible',timeout:9500});
  await page.getByRole('row').nth(1).waitFor({state:'visible',timeout:4500});
  const url=new URL(page.url());
  if (url.origin!==origin || !['/workspace/aeroview/'+id,'/en/workspace/aeroview/'+id].includes(url.pathname)) return null;
  for (let i=0;i<6;i++) {
    const text=await page.evaluate(()=>document.body.innerText);
    const bulletin=fromAeroDisplay(id,text,new Date());
    if (bulletin) return bulletin;
    if (i<5) await page.waitForTimeout(250);
  }
  return null;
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
      const queue=needed.slice();
      await Promise.allSettled(needed.slice(0,3).map(async()=>{
        const page=await context.newPage();
        while (queue.length && !page.isClosed()) {
          const id=queue.shift()!;
          collected.set(id,await readPage(page,id).catch(()=>null));
        }
      }));
    },22000).catch(()=>{}).finally(()=>{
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
