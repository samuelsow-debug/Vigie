import type { APIResponse, BrowserContext } from 'playwright-core';

export const origin = 'https://spaces.navcanada.ca';

// Shared, short-lived browser with no account, application credentials or cross-site requests.
export async function withAeroBrowser(read:(context:BrowserContext)=>Promise<void>, batch=false) {
  const [{default:binary},{chromium}]=await Promise.all([import('@sparticuz/chromium'),import('playwright-core')]);
  const executablePath=await binary.executablePath();
  const browser=await chromium.launch({
    executablePath,headless:true,timeout:6000,args:['--no-zygote','--disable-gpu','--disable-webgl'],
    env:{PATH:process.env.PATH??'',LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH??'',
      FONTCONFIG_PATH:process.env.FONTCONFIG_PATH??'',HOME:'/tmp',LANG:'en_US.UTF-8'},
  });
  const timer=setTimeout(()=>void browser.close().catch(()=>{}),batch ? 22400 : 18500);
  try {
    const context=await browser.newContext({locale:'en-CA',viewport:{width:1600,height:1000},acceptDownloads:false,serviceWorkers:'block'});
    // Playwright routing disables Chromium's HTTP cache. Within one ATIS batch only,
    // share static JS and CSS downloads, never documents, observations or session data.
    const files=new Map<string,Promise<APIResponse|null>>();
    await context.route('**/*',async route=>{
      const req=route.request(), u=new URL(req.url());
      const allowed=u.protocol==='https:' && (u.hostname==='navcanada.ca' || u.hostname.endsWith('.navcanada.ca'));
      if (!allowed || ['font','media','image'].includes(req.resourceType())) return route.abort();
      if (batch && u.origin===origin && req.method()==='GET' && ['script','stylesheet'].includes(req.resourceType()) &&
          /\.(?:m?js|css)$/.test(u.pathname) && !u.search && (files.has(u.href) || files.size<100)) {
        let download=files.get(u.href);
        if (!download) {
          download=route.fetch({timeout:6500,maxRedirects:0}).then(res=>{
            const hdr=res.headers();
            return res.ok() && !hdr['set-cookie'] && /javascript|text\/css/i.test(hdr['content-type']??'') &&
              !/no-store|private/i.test(hdr['cache-control']??'') ? res : null;
          }).catch(()=>null);
          files.set(u.href,download);
        }
        const response=await download;
        if (response) return route.fulfill({response});
      }
      return route.continue();
    });
    await read(context);
  } finally {
    clearTimeout(timer);
    await browser.close().catch(()=>{});
  }
}
