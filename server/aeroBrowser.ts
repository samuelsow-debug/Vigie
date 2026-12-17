import type { BrowserContext, Page } from 'playwright-core';

export const origin = 'https://spaces.navcanada.ca';

// Shared, short-lived browser with no account, application credentials or cross-site requests.
export async function withAeroBrowser(read:(context:BrowserContext)=>Promise<void>, timeout=18500) {
  const [{default:binary},{chromium}]=await Promise.all([import('@sparticuz/chromium'),import('playwright-core')]);
  const executablePath=await binary.executablePath();
  const browser=await chromium.launch({
    executablePath,headless:true,timeout:6000,args:['--no-zygote','--disable-gpu','--disable-webgl'],
    env:{PATH:process.env.PATH??'',LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH??'',
      FONTCONFIG_PATH:process.env.FONTCONFIG_PATH??'',HOME:'/tmp',LANG:'en_US.UTF-8'},
  });
  const timer=setTimeout(()=>void browser.close().catch(()=>{}),timeout);
  try {
    const context=await browser.newContext({locale:'en-CA',viewport:{width:1600,height:1000},acceptDownloads:false,serviceWorkers:'block'});
    await context.route('**/*',route=>{
      const u=new URL(route.request().url());
      const allowed=u.protocol==='https:' && (u.hostname==='navcanada.ca' || u.hostname.endsWith('.navcanada.ca'));
      return allowed && !['font','media','image'].includes(route.request().resourceType()) ? route.continue() : route.abort();
    });
    await read(context);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(()=>{});
  }
}

async function openStation(page:Page,id:string) {
  if (!/^C[A-Z]{3}$/.test(id)) return false;
  const stationPath='/workspace/aeroview/'+id;
  const target=origin+'/en'+stationPath;
  // Return via the official directory to avoid loading a new site for every airport.
  const switched=page.url()!=='about:blank' && await (async()=>{
    await page.locator('main a[href="/workspace/aeroview"]').first().click({timeout:2000});
    const link=page.getByRole('link',{name:id,exact:true});
    const href=await link.getAttribute('href',{timeout:2500});
    if (!href || new URL(href,origin).href!==target) return false;
    await link.click({timeout:2000});
    return true;
  })().catch(()=>false);
  if (!switched) {
    const response=await page.goto(target,{waitUntil:'domcontentloaded',timeout:10000});
    if (!response?.ok() || new URL(page.url()).origin!==origin) return false;
  }
  // The page title can lag the bulletin. Readers independently confirm the station
  // heading, runway rows, ATIS header or sensor assignment at the time of capture.
  await page.getByText('NC-Aeroview - '+id,{exact:true}).first().waitFor({state:'visible',timeout:9500});
  await page.getByRole('row').nth(1).waitFor({state:'visible',timeout:4500});
  const url=new URL(page.url());
  return url.origin===origin && [stationPath,'/en'+stationPath].includes(url.pathname);
}

export async function readAeroStations<T>(ids:string[],read:(page:Page,id:string)=>Promise<T|null>) {
  const collected = new Map<string,T|null>();
  const queue=[...new Set(ids)];
  if (!queue.length) return collected;
  await withAeroBrowser(async context=>{
    await Promise.allSettled(queue.slice(0,3).map(async()=>{
      const page=await context.newPage();
      page.setDefaultTimeout(1800);
      while (queue.length && !page.isClosed()) {
        const id=queue.shift()!;
        try { collected.set(id,await openStation(page,id) ? await read(page,id) : null); }
        catch { collected.set(id,null); }
      }
    }));
  },22000);
  return collected;
}
