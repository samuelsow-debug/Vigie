"""Exercise the website viewer with a synthetic canvas stream. No real tab or sign-in required."""
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8787'
SITE = 'https://spaces.navcanada.ca/workspace/airsit'
errors = []
events = []

FIXTURE = """(() => {
  if (window !== window.top) return;
  if (!navigator.mediaDevices) Object.defineProperty(navigator,'mediaDevices',{value:{}});
  const f=window.fixture={mode:'browser',streams:[],options:[]};
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{configurable:true,value:async options=>{
    f.options.push(options);
    const mode=f.mode;
    if (mode==='deny') throw new DOMException('cancelled','NotAllowedError');
    const canvas=document.createElement('canvas');
    canvas.width=640; canvas.height=360;
    const g=canvas.getContext('2d');
    g.fillStyle='#123'; g.fillRect(0,0,640,360);
    const s=canvas.captureStream(5);
    const t=s.getVideoTracks()[0];
    const loop=setInterval(()=>{if(t.readyState==='ended') clearInterval(loop); else g.fillRect(0,0,2,2)},100);
    t.getSettings=()=>({displaySurface:mode==='pending'?'browser':mode});
    if (mode==='extra') s.addTrack(t.clone());
    f.streams.push(s);
    if (mode==='pending') await new Promise(resolve=>{f.resume=resolve});
    return s;
  }});
})()"""

def check(name, value):
    assert value, name
    print('PASS',name)


def open_map(browser, w=1366, h=860, lang='en', capture=True, query='?view=airsit'):
    ctx=browser.new_context(viewport={'width':w,'height':h},has_touch=w<1200,locale=lang)
    pg=ctx.new_page()
    pg.set_default_timeout(5500)
    pg.on('pageerror',lambda e: errors.append(str(e)))

    def route(r):
        url=r.request.url
        if url==SITE:
            events.append(r.request.headers.get('referer'))
            return r.fulfill(content_type='text/html',body='<p>NC-SPACES fixture</p>')
        if not url.startswith(BASE+'/'):
            return r.fulfill(status=204,body='')
        if '/api/' in url:
            return r.fulfill(json={'auth':False,'version':'2.0.0','stations':{},'sources':[],
                                   'notams':[],'airports':{},'layers':[]})
        r.continue_()

    ctx.route('**/*',route)
    data={'version':2,'state':{'prefs':{'view':'overview','lang':lang,'demo':False,'refreshSec':0},
          'layerPrefs':{'base':'aviation','panel':False,'on':{'airports':True}}}}
    pg.add_init_script("if (window === top) localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(data))+")")
    pg.add_init_script(FIXTURE if capture else """if (navigator.mediaDevices)
        Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:undefined})""")
    pg.goto(BASE+'/'+query)
    pg.locator('.mapwrap').wait_for()
    return ctx, pg


def desktop(browser):
    ctx,pg=open_map(browser)
    panel=pg.locator('#airsit-website')
    panel.wait_for()
    link=panel.locator('a')
    check('No automatic capture or visit',not events and pg.evaluate('!fixture.options.length') and not panel.locator('iframe').count())
    check('Independent official tab',link.get_attribute('href')==SITE and link.get_attribute('target')=='_blank'
          and set(link.get_attribute('rel').split())=={'noopener','noreferrer'})
    select=panel.get_by_role('button',name='Show tab in Vigie')
    stopped="fixture.streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))"
    track='fixture.streams.at(-1).getVideoTracks()[0]'
    close=panel.get_by_role('button',name='Close the AirSit panel')
    launch=pg.locator('[data-site-toggle]')

    def choose(mode='browser'):
        pg.evaluate('mode=>{fixture.mode=mode}',mode)
        select.click()
        if mode=='browser':
            pg.wait_for_function("document.querySelector('.as-screen video')?.videoWidth===640")

    for mode in ['deny','window','monitor','unknown','extra']:
        choose(mode)
        expect(panel.locator('[role=status]')).to_contain_text('cancelled' if mode=='deny' else 'Choose only')
        check('No playback for '+mode, not panel.locator('video').count() and pg.evaluate(stopped))

    choose()
    check('Tab only with no audio',pg.evaluate("""fixture.options.every(o=>o.video.displaySurface==='browser'
        && !o.audio && o.monitorTypeSurfaces==='exclude' && o.surfaceSwitching==='exclude' && o.selfBrowserSurface==='exclude')"""))
    check('Local muted video with no AirSit website request',not events and panel.locator('video').evaluate(
        "v=>v.srcObject===fixture.streams.at(-1) && v.muted && !v.src && !v.paused"))
    pg.evaluate(track+".dispatchEvent(new Event('mute'))")
    expect(panel.locator('.as-paused')).to_be_visible()
    pg.evaluate(track+".dispatchEvent(new Event('unmute'))")
    expect(panel.locator('.as-paused')).to_have_count(0)
    check('Paused video covered until resumed',pg.evaluate(track+".readyState==='live'"))
    panel.get_by_role('button',name='Enlarge AirSit').click()
    expect(pg.locator('.mapwrap')).not_to_be_visible()
    panel.get_by_role('button',name='Split view').click()
    expect(pg.locator('.mapwrap')).to_be_visible()
    check('Resize keeps the same stream',pg.evaluate("fixture.options.length===6 && !("+stopped+")"))
    panel.locator('.as-stop').click()
    check('Stop clears the stream',pg.evaluate(stopped) and not panel.locator('video').count())
    choose()
    pg.evaluate(track+".stop(); "+track+".dispatchEvent(new Event('ended'))")
    expect(panel.locator('[role=status]')).to_contain_text('ended')
    check('Browser stop removes video',not panel.locator('video').count())
    choose()
    close.click()
    expect(launch).to_be_focused()
    check('Close stops and returns focus',pg.evaluate(stopped))
    launch.click()
    choose('pending')
    pg.wait_for_function("typeof fixture.resume === 'function'")
    close.click()
    pg.evaluate("fixture.resume()")
    pg.wait_for_function(stopped)
    check('Late grant discarded',not panel.count())
    launch.click()
    choose()
    pg.evaluate("window.dispatchEvent(new Event('pagehide'))")
    expect(select).to_be_visible()
    check('Page hide releases stream',pg.evaluate(stopped))
    choose()
    pg.keyboard.press('2')
    expect(panel).to_have_count(0)
    pg.wait_for_function(stopped)
    check('Leaving Map releases stream without opening NC-SPACES',not events)
    ctx.close()


def fallback(browser,w,h):
    ctx,pg=open_map(browser,w,h,'fr',False)
    panel=pg.locator('#airsit-website')
    panel.wait_for()
    check(f'{w} website and external link only when capture unavailable',panel.locator('.as-start button').count()==1
          and panel.locator('a').get_attribute('href')==SITE and pg.evaluate('document.body.scrollWidth<=innerWidth'))
    before=len(events)
    panel.get_by_role('button',name='Afficher le site ici').click()
    expect(pg.frame_locator('#airsit-website iframe').locator('p')).to_have_text('NC-SPACES fixture')
    frame=panel.locator('iframe')
    check(f'{w} explicit request without referrer or nested screen sharing',events[before:]==[None] and
          "display-capture 'none'" in frame.get_attribute('allow') and 'allow-top-navigation' not in frame.get_attribute('sandbox'))
    panel.get_by_role('button',name='Agrandir AirSit').click()
    expect(pg.locator('.mapwrap')).not_to_be_visible()
    check(f'{w} readable enlarged frame',frame.bounding_box()['height']>=245)
    panel.get_by_role('button',name='Options').click()
    expect(frame).to_have_count(0)
    panel.get_by_role('button',name='Fermer le volet AirSit').click()
    expect(pg.locator('.mapwrap')).to_be_visible()
    check(f'{w} closing restores Vigie map',not panel.count())
    ctx.close()


with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--no-sandbox'])
    desktop(browser)
    for w,h in [(1024,768),(820,1180),(390,844)]:
        fallback(browser,w,h)
    ctx,page=open_map(browser,query='?preview=airsit&view=airsit')
    expect(page.locator('.ac-airsit')).to_have_count(6)
    check('Isolated demo has no site controls',not page.locator('[data-site-toggle],.as-site').count())
    ctx.close()
    browser.close()
    check('No page errors',not errors)
