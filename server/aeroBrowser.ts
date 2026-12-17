import type { BrowserContext } from 'playwright-core';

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
