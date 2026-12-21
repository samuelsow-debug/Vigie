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
  const f=window.fixture={mode:'browser',streams:[],options:[],paints:0,frames:new Set()};
  // Count distinct native frames delivered before an overlay is attached, not subsequent draws.
  const request=HTMLVideoElement.prototype.requestVideoFrameCallback;
  HTMLVideoElement.prototype.requestVideoFrameCallback=function(callback) {
    return request.call(this,(now,meta)=>{
      if(!document.querySelector('.as-raster')) f.frames.add(meta.presentedFrames);
      callback.call(this,now,meta);
    });
  };
  Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{configurable:true,value:async options=>{
    f.options.push(options);
    const mode=f.mode;
    if (mode==='deny') throw new DOMException('cancelled','NotAllowedError');
    const canvas=document.createElement('canvas');
    canvas.width=640; canvas.height=360;
    const g=canvas.getContext('2d');
    g.fillStyle='#123'; g.fillRect(0,0,640,360);
    let tick=0;
    function paint() {
      f.paints++;
      if(!f.runways) return;
      g.fillStyle='#223842';g.fillRect(0,0,640,360);
      if(f.blank) return;
      g.save();
      g.translate(320+(f.offset||0),180);
      g.scale(f.scale||1,f.scale||1);
      g.translate(-320,-180);
      g.strokeStyle='#a5b9c9';g.lineWidth=9;
      g.beginPath();g.moveTo(140,308);g.lineTo(335,95);
      g.moveTo(299,341);g.lineTo(469,155);g.stroke();
      g.fillStyle='#fff';g.font='11px sans-serif';
      for(const [x,y,id] of [[140,308,'06L'],[335,95,'24R'],[469,155,'24L'],[299,341,'06R']])g.fillText(id,x+3,y+4);
      g.fillStyle='#ffb340';g.fillRect(190+(tick++%70),156,10,9);
      g.restore();
    }
    paint();
    const s=canvas.captureStream(5);
    const t=s.getVideoTracks()[0];
    const loop=setInterval(()=>{if(t.readyState==='ended') clearInterval(loop); else if(!f.drop) {paint();g.fillRect(0,0,2,2)}},100);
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
    ctx=browser.new_context(viewport={'width':w,'height':h},has_touch=w<1200,locale=lang,bypass_csp=True)  # its wait conditions are evaluated as text (see csp.py)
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
          'layerPrefs':{'base':'aviation','panel':False,'on':{'airports':True,'runways':True}}}}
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


def verify_projection(pg, offset=0, scale=1):
    # Compare the captured thresholds to Leaflet's independently rendered runways.
    # 06R is a holdout, unused by the three-point fit. Allow 3 capture pixels plus
    # rounding in Leaflet's projected SVG coordinates, at any Vigie map zoom.
    pg.wait_for_function("""([offset,scale])=>{
      const canvas=document.querySelector('.as-raster');
      if(!canvas || canvas.hidden) return false;
      const t=new DOMMatrix(getComputedStyle(canvas).transform);
      const pane=canvas.parentElement.getBoundingClientRect();
      const tolerance=3*Math.hypot(t.a,t.b)+1.5;
      const camera=(x,y)=>new DOMPoint(320+offset+(x-320)*scale,180+(y-180)*scale);
      return [['06L',140,308,335,95],['06R',299,341,469,155]].every(([id,x0,y0,x1,y1])=>{
        const rw=document.querySelector('.rwb-CYUL-'+id);
        if(!rw || !rw.getScreenCTM() || !rw.getTotalLength()) return false;
        const mid=camera((x0+x1)/2,(y0+y1)/2);
        if(canvas.getContext('2d').getImageData(mid.x,mid.y,1,1).data[2]<140) return false;
        return [[x0,y0],[x1,y1]].every(([x,y],end)=>{
          const mark=camera(x,y).matrixTransform(t);
          const threshold=rw.getPointAtLength(end*rw.getTotalLength()).matrixTransform(rw.getScreenCTM());
          return Math.hypot(mark.x+pane.x-threshold.x,mark.y+pane.y-threshold.y)<=tolerance;
        });
      });
    }""",arg=[offset,scale],timeout=11000)
    expect(pg.locator('.as-raster')).to_be_visible()


def stays_removed(pg, name):
    # Leave several incoming frames available to any unwanted automatic retry.
    pg.wait_for_function("n=>fixture.paints>=n+18 || !!document.querySelector('.as-raster')",
                         arg=pg.evaluate('fixture.paints'))
    check(name,not pg.locator('.as-raster').count())


def overlay(browser):
    ctx,pg=open_map(browser)
    panel=pg.locator('#airsit-website')
    pg.evaluate('window.fixture.runways=true')
    panel.get_by_role('button',name='Black map? Check WebGL').click()
    expect(panel.locator('[role=status]')).to_contain_text('WebGL')
    panel.get_by_role('button',name='Show tab in Vigie').click()
    align=panel.get_by_role('button',name='Align CYUL manually')
    apply=panel.get_by_role('button',name='Overlay on map')
    target=panel.locator('.as-target')
    layer=pg.locator('.as-raster')
    def point(x,y):
        px,py=target.evaluate('(el,p)=>{let q=new DOMPoint(...p).matrixTransform(el.getScreenCTM());return [q.x,q.y]}',[x,y])
        pg.mouse.click(px,py)
    def place(first=False):
        pg.wait_for_function("""()=>{
          const tmp=document.createElement('canvas'), ctx=tmp.getContext('2d');
          ctx.drawImage(document.querySelector('.as-screen video'),-138,-304);
          return ctx.getImageData(4,2,1,1).data[2]>135 && ctx.getImageData(25,20,1,1).data[0]<75;
        }""")
        if first:
            panel.locator('.as-inspect').click()
            expect(panel.locator('.as-steps')).to_contain_text('suggested')
            check('Manual review exposes the three detected ends',target.locator('circle').count()==6 and not layer.count())
            panel.get_by_role('button',name='Choose points manually').click()
        else:
            align.click()
        expect(target).to_be_visible()
        if first:
            point(10,10)
            expect(panel.locator('.as-steps')).to_contain_text('inside the outline')
        for x,y in [(140,308),(469,155)]: point(x,y)
        if first:
            point(200,160)
            expect(panel.locator('.as-steps')).to_contain_text('do not match')
            check('Refuses incorrect landmark geometry',not layer.count() and not apply.count())
            pg.screenshot(path='/tmp/shots/air-align.png')
        point(335,95)
        if not apply.count():
            print('Current alignment prompt',panel.locator('footer').inner_text())
            pg.screenshot(path='/tmp/shots/alignment-fail.png')
        apply.click()
        verify_projection(pg)
    verify_projection(pg)
    check('CYUL auto-placed on two distinct frames without saving',
          pg.evaluate("fixture.frames.size>=2 && !localStorage.getItem('vigie.airsit.align.v1.CYUL')"))
    place(True)
    expect(panel.locator('.as-image-controls')).to_contain_text('Approximate video')
    check('Registration adds one non-interactive canvas and no aircraft records',
          layer.count()==1 and layer.evaluate("n=>getComputedStyle(n).pointerEvents==='none'") and not pg.locator('.ac-airsit').count())
    check('Above basemap and tiles, below markers',layer.evaluate("n=>getComputedStyle(n).zIndex==='350'"))
    pg.screenshot(path='/tmp/shots/air-video.png')
    pg.evaluate("""window.checkMotion=()=>{
      const c=document.querySelector('.as-raster');
      const pixel=c.getContext('2d').getImageData(0,160,640,1).data;
      return Array.from(pixel).findIndex((n,i)=>i%4===0 && n>240);
    }""")
    start=pg.evaluate('checkMotion()')
    pg.wait_for_function('p=>checkMotion()!==p',arg=start)
    check('Motion is propagated from incoming video frames',start>0)
    check('Header and account excluded from overlay',layer.evaluate("n=>n.getContext('2d').getImageData(300,12,1,1).data[3]===0"))
    initial=layer.bounding_box()
    pg.locator('.leaflet-control-zoom-in').click()
    pg.wait_for_function("(w)=>{const l=document.querySelector('.as-raster');return l&&!l.hidden && l.getBoundingClientRect().width>w*1.9}",arg=initial['width'])
    verify_projection(pg)
    check('Both runways follow Leaflet zoom',abs(layer.bounding_box()['width']/initial['width']-2)<.02)
    panel.locator('input[type=range]').fill('46')
    expect(layer).to_have_css('opacity','0.46')
    compare=panel.locator('.as-contrast button')
    compare.click()
    expect(layer).to_have_css('opacity','0')
    compare.click()
    expect(layer).to_have_css('opacity','0.46')
    pg.evaluate('fixture.runways=false')
    pg.evaluate("document.querySelector('.as-screen video').srcObject.getVideoTracks()[0].dispatchEvent(new Event('mute'))")
    expect(layer).to_have_count(0)
    check('Muting immediately removes the image',panel.locator('.as-paused').is_visible())
    pg.evaluate("fixture.runways=true;fixture.streams.at(-1).getVideoTracks()[0].dispatchEvent(new Event('unmute'))")
    verify_projection(pg)
    expect(layer).to_have_css('opacity','0.46')
    check('User-chosen points, zoom and opacity restored after unmute',
          'reapplied' in panel.inner_text() and abs(layer.bounding_box()['width']/initial['width']-2)<.02)
    pg.evaluate('fixture.blank=true')
    expect(layer).to_have_count(0)
    expect(panel.locator('footer')).to_contain_text('landmarks',timeout=10000)
    stays_removed(pg,'Loss of reference keeps overlay removed')
    pg.evaluate('fixture.blank=false')
    verify_projection(pg)
    panel.get_by_role('button',name='Remove overlay').click()
    expect(layer).to_have_count(0)
    stays_removed(pg,'Remove overlay suspends auto-placement even with live runways')
    check('Unpin returns to the same tab',pg.evaluate('fixture.options.length===1'))
    place()
    pg.evaluate('fixture.runways=false')
    # Let the last frame reach the overlay before the source goes silent.
    pg.wait_for_function('n=>fixture.paints>=n+8',arg=pg.evaluate('fixture.paints'))
    pg.evaluate('fixture.drop=true')
    expect(layer).to_have_count(0,timeout=9500)
    expect(panel.locator('footer')).to_contain_text('monitoring paused')
    pg.evaluate('fixture.drop=false')
    stays_removed(pg,'Missing frames followed by the same frozen map cannot reactivate the overlay')
    pg.evaluate('fixture.runways=true')
    verify_projection(pg)
    pg.evaluate("fixture.runways=false")
    expect(layer).to_have_count(0,timeout=36000)
    expect(panel.locator('footer')).to_contain_text('monitoring paused')
    stays_removed(pg,'Unchanging map stays removed even though corner frames still update')
    pg.evaluate('fixture.runways=true')
    verify_projection(pg)
    pg.locator('[data-work-tools] select').select_option('CYOW')
    expect(layer).to_have_count(0)
    expect(panel.locator('footer')).to_contain_text('not recognized')
    expect(panel.get_by_role('button',name='Align CYOW manually')).to_be_visible()
    check('Changing airport removes the old registration',not layer.count())
    pg.locator('[data-work-tools] select').select_option('CYUL')
    expect(layer).to_be_visible()
    check('Back to CYUL with no clicks', 'reapplied' in panel.inner_text())
    pg.keyboard.press('2')
    expect(layer).to_have_count(0)
    check('Leaving map clears image and stops the tab',pg.evaluate("fixture.streams[0].getVideoTracks()[0].readyState==='ended'"))
    ctx.close()


def automatic(browser):
    ctx,pg=open_map(browser,1366,880,'fr')
    panel=pg.locator('#airsit-website')
    layer=pg.locator('.as-raster')
    share=panel.get_by_role('button',name='Afficher l’onglet dans Vigie')
    stop=panel.locator('.as-stop')
    key='vigie.airsit.align.v1.CYUL'
    def saved():
        return pg.evaluate('key=>localStorage.getItem(key)',key)
    def start(offset=0):
        pg.evaluate('n=>{fixture.runways=true;fixture.offset=n}',offset)
        share.click()
    start()
    verify_projection(pg)
    check('Live match does not implicitly save a profile',not saved())
    panel.locator('.as-inspect').click()
    expect(panel.locator('.as-steps')).to_contain_text('proposées')
    panel.get_by_role('button',name='Superposer sur la carte').click()
    expect(layer).to_be_visible()
    original=saved()
    check('A compact airport profile without a saved screenshot',original and len(original)<1600
          and set(json.loads(original))=={'layout','site','w','h','points','keys'})
    stop.click()
    pg.reload()
    start()
    verify_projection(pg)
    check('Reopened preview reuses approved alignment on two fresh frames',
          'réappliqué automatiquement' in panel.inner_text() and pg.evaluate('fixture.frames.size>=2'))
    pg.evaluate('fixture.offset=35')
    verify_projection(pg,offset=35)
    check('Live camera pan automatically realigns without altering the saved profile',saved()==original)
    pg.evaluate('fixture.scale=0.86')
    verify_projection(pg,offset=35,scale=.86)
    check('Live camera zoom automatically realigns without replacing the capture',
          pg.evaluate('fixture.options.length===1') and saved()==original)
    stop.click()
    start(35)
    verify_projection(pg,offset=35,scale=.86)
    check('New capture with changed framing preserves the approved profile',saved()==original)
    panel.get_by_role('button',name='Retirer la couche').click()
    expect(panel.get_by_role('button',name='Oublier l’alignement de CYUL')).to_be_visible()
    panel.get_by_role('button',name='Relancer la détection').click()
    verify_projection(pg,offset=35,scale=.86)
    check('Explicit retry leaves the previous profile available',saved()==original)
    stop.click()
    pg.evaluate('fixture.runways=false')
    share.click()
    expect(panel.locator('footer')).to_contain_text('ne correspondent plus',timeout=10000)
    stays_removed(pg,'A blank tab cannot reactivate a saved layer')
    panel.get_by_role('button',name='Oublier l’alignement de CYUL').click()
    check('Forget removes only this profile',not saved())
    stop.click()
    start()
    verify_projection(pg,scale=.86)
    check('Fresh detection after forgetting does not restore the old profile',not saved())
    ctx.close()


def fallback(browser,w,h):
    ctx,pg=open_map(browser,w,h,'fr',False)
    panel=pg.locator('#airsit-website')
    panel.wait_for()
    check(f'{w} website and external link only when capture unavailable',panel.locator('.as-start .as-choices button').count()==1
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
    automatic(browser)
    overlay(browser)
    desktop(browser)
    for w,h in [(1024,768),(820,1180),(390,844)]:
        fallback(browser,w,h)
    ctx,page=open_map(browser,query='?preview=airsit&view=airsit')
    expect(page.locator('.ac-airsit')).to_have_count(6)
    check('Isolated demo has no site controls',not page.locator('[data-site-toggle],.as-site').count())
    ctx.close()
    browser.close()
    check('No page errors',not errors)
