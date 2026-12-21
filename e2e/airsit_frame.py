"""Run against a local Vigie build. The cross-origin site is mocked, no capture or credentials."""
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8787'
SITE = 'https://spaces.navcanada.ca/workspace/airsit'
UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
FIXTURE = """<!doctype html><meta charset='utf-8'><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;background:#313131;color:white;font:20px sans-serif}
header{background:#064d92;padding:20px}svg{position:absolute;top:0;left:0;pointer-events:none}
@keyframes flight {to {transform:translate(60px,-66px)}} #plane{animation:flight 2s infinite alternate linear}</style>
<header>NC-AirSit · TEST · CYUL<br><button id="choose" onclick="this.innerText='OK'">CYUL</button></header>
<svg width="1100" height="1088">
<path d="M60 738L604 278L1012 425L629 928L217 955Z" fill="#626262"/>
<path d="M254 774L656 336 M581 841L931 460" stroke="black" stroke-width="13"/>
<path d="M280 802L685 370 M551 811L890 450" stroke="#aaa" stroke-width="12"/>
<g id="plane" fill="#f5d230"><text x="375" y="601">TEST01</text><circle cx="395" cy="629" r="10"/></g>
</svg>"""
def check(label, condition):
    assert condition, label
    print("PASS",label,flush=True)

def run(browser,w,h,fr):
    ctx=browser.new_context(viewport=dict(width=w,height=h), locale='fr-CA' if fr else 'en-CA',
                            device_scale_factor=2, is_mobile=True, has_touch=True, user_agent=p.devices['iPad Pro 11']['user_agent'] if webkit else UA)
    page=ctx.new_page()
    errors, hits=[], []
    page.on('pageerror',lambda e:errors.append(str(e)) or print('Page error',str(e),e.stack,flush=True))
    page.set_default_timeout(7000)
    def route(r):
        url=r.request.url
        if url==SITE:
            hits.append(r.request.headers.get('referer'))
            return r.fulfill(content_type='text/html',body=FIXTURE)
        if not url.startswith(BASE+'/'):
            return r.fulfill(status=204,body='')
        if '/api/' in url:
            return r.fulfill(json={'auth':False,'version':'2.0.0','stations':{},'sources':[],
                                   'notams':[],'airports':{},'layers':[]})
        r.continue_()
    ctx.route('**/*',route)
    data={'version':2,'state':{'prefs':{'view':'map','lang':'fr' if fr else 'en','demo':False,'sidebar':False,'theme':'light','refreshSec':0,'selected':'CYUL'},
          'layerPrefs':{'base':'aviation','panel':False,'on':{'airports':True,'runways':True}}}}
    page.add_init_script("""if(window===top){
    localStorage.setItem('vigie.v1',"""+json.dumps(json.dumps(data))+""");
    window.calls=0;
    if(!navigator.mediaDevices)Object.defineProperty(navigator,'mediaDevices',{value:{}});
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:()=>{window.calls++;throw Error('Screen sharing');},configurable:true});
    }""")
    def shot(name):
        if os.environ.get('AS_SHOTS'):
            page.screenshot(path=os.environ['AS_SHOTS']+str(w)+name+'.png',scale='css',full_page=True)
    page.goto(BASE+'/?view=airsit')
    panel=page.locator('.as-site')
    open_button=panel.locator('.as-no-share')
    expect(open_button).to_be_visible()
    check('No capture button or provider request on iPad',not hits and not panel.get_by_text('Show tab in Vigie').count() and not panel.get_by_text('Afficher l’onglet dans Vigie').count())
    shot('start')
    key='vigie.airsit.frame.v1.CYUL'
    if fr:
        # Returning user with the prior embedded preset.
        old={'site':'CYUL','layout':'06L@19803637,24018696|24L@19812772,24014455|24R@19809060,24012791',
             'points':[{'x':251,'y':771},{'x':927,'y':456},{'x':654,'y':334}]}
        page.evaluate('([key,item])=>localStorage.setItem(key,JSON.stringify(item))',[key,old])
    before=page.evaluate('key=>localStorage.getItem(key)',key)
    open_button.tap()
    frame=page.locator('.as-plane iframe')
    board=page.locator('.as-board')
    tool=panel.locator('.as-frame-tools')
    main=tool.locator('.as-select')
    target=panel.locator('.as-frame-target')
    axes=panel.locator('.as-frame-axes')
    layer=page.locator('.as-frame-layer')
    btn=page.frame_locator('.as-plane iframe').locator('button')
    expect(btn).to_be_visible()
    # a real touch: Playwright gives positions inside a scaled frame as if it were not scaled
    box,outer=btn.bounding_box(),frame.bounding_box()
    scale=outer['width']/frame.evaluate('f=>f.clientWidth')
    page.touchscreen.tap(outer['x']+(box['x']-outer['x']+box['width']/2)*scale,outer['y']+(box['y']-outer['y']+box['height']/2)*scale)
    expect(btn).to_have_text('OK')
    check('Interactive source in a single isolated frame',hits==[None] and "display-capture 'none'" in frame.get_attribute('allow'))
    expect(axes.locator('line')).to_have_count(2)
    def lines(svg):
        return svg.locator('line').evaluate_all("list=>list.map(l=>['x1','y1','x2','y2'].map(a=>l.getAttribute(a)))")
    preset=lines(axes)
    expect(main).to_have_text('Superposer CYUL' if fr else 'Overlay CYUL')
    check('Both axes ready without point entry, site stays interactive',not layer.count() and not target.count()
          and not frame.evaluate('f=>f.inert') and axes.evaluate("el=>getComputedStyle(el).pointerEvents==='none'"))
    shot('setup')
    main.tap()
    expect(layer).to_be_visible()
    check('One tap overlays CYUL without changing saved settings',frame.evaluate('f=>f.inert') and not target.count()
          and not axes.count() and before==page.evaluate('key=>localStorage.getItem(key)',key))
    def placed():
        page.wait_for_function("""()=>{const a=document.querySelector('.mapbox')?.getBoundingClientRect(),b=document.querySelector('.as-frame-layer')?.getBoundingClientRect();
        return a && b && a.width>250 && Math.abs(a.x-b.x)+Math.abs(a.y-b.y)+Math.abs(a.height-b.height)+Math.abs(a.width-b.width)<3 &&
          document.querySelector('.as-plane').style.transform.startsWith('matrix') && getComputedStyle(document.querySelector('.as-plane')).visibility==='visible'}""")
    def alignment(zoomed=False):
        # Compare both independent pavement lines with Leaflet vectors. When
        # zoomed the ends are clipped, so compare interior samples instead.
        page.wait_for_function("""zoomed=>{
          const node=document.querySelector('.as-plane');
          const matrix=new DOMMatrix(getComputedStyle(node).transform);
          const b=document.querySelector('.as-frame-layer').getBoundingClientRect();
          return [['06L',254,774,656,336],['06R',581,841,931,460]].every(([id,x0,y0,x1,y1])=>{
            const rw=document.querySelector('.rwb-CYUL-'+id);
            if(!rw || !rw.getScreenCTM())return false;
            const pt=rw.getPointAtLength(0).matrixTransform(rw.getScreenCTM());
            const end=rw.getPointAtLength(rw.getTotalLength()).matrixTransform(rw.getScreenCTM());
            const dx=end.x-pt.x,dy=end.y-pt.y;
            if(!dx || !dy)return false;
            return (zoomed?[.45,.60]:[0,1]).every(f=>{
              const orig=new DOMPoint(x0+(x1-x0)*f,y0+(y1-y0)*f).matrixTransform(matrix);
              const x=b.x+orig.x-pt.x,y=b.y+orig.y-pt.y;
              const u=zoomed?(dx*x+dy*y)/(dx*dx+dy*dy):f;
              return u>=0 && u<=1 && Math.hypot(x-u*dx,y-u*dy)<Math.hypot(matrix.a,matrix.b)*2+1.5;
            });
          });
        }""",arg=zoomed)
    placed()
    alignment()
    check('Both runway axes aligned to the projected Vigie map', True)
    shot('placed')
    check('Visible over map, pointer falls through to Leaflet',layer.evaluate("""el=>{
        let b=el.getBoundingClientRect(),t=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
        return !!t.closest('.mapbox') && getComputedStyle(el).pointerEvents==='none';
    }"""))
    check('Clock warning and no desktop sharing',page.evaluate('calls===0') and ('non vérifiées' if fr else 'unverified') in tool.inner_text())
    tool.locator('.as-contrast input').fill('53')
    expect(panel.locator('.as-plane')).to_have_css('opacity','0.53')
    contrast=tool.locator('.as-contrast button')
    contrast.tap()
    expect(panel.locator('.as-plane')).to_have_css('opacity','0')
    contrast.tap()
    expect(panel.locator('.as-plane')).to_have_css('opacity','0.53')
    check('Compare basemap without interrupting the source', len(hits)==1)
    check('Page has no horizontal overflow',page.evaluate('document.body.scrollWidth<=innerWidth+1'))
    width=frame.bounding_box()['width']
    page.locator('.leaflet-control-zoom-in').tap()
    page.wait_for_function('(old)=>document.querySelector(".as-plane iframe").getBoundingClientRect().width>old*1.8',arg=width)
    placed()
    alignment(zoomed=True)
    check('Magnification keeps fixed frame and session',frame.evaluate('el=>el.clientWidth===1100 && el.clientHeight===1088') and len(hits)==1)
    tool.get_by_role('button',name='Recentrer' if fr else 'Recenter').tap()
    page.set_viewport_size(dict(width=h,height=w))
    placed()
    alignment(zoomed=True)
    check('Rotation keeps the same frame',len(hits)==1)
    shot('rotate')
    main.tap()
    expect(layer).to_have_count(0)
    expect(btn).to_have_text('OK')
    check('Back to source restores interaction',not frame.evaluate('f=>f.inert'))
    tool.locator('.as-frame-edit').tap()
    expect(target.locator('g')).to_have_count(3)
    check('Optional review is separate',not layer.count() and frame.evaluate('f=>f.inert') and target.locator('line').count()==2)
    shot('review')
    tool.get_by_role('button',name='Placer les points manuellement' if fr else 'Choose points manually').tap()
    def point(x,y):
        box=target.bounding_box()
        page.touchscreen.tap(box['x']+box['width']*x/1100,box['y']+box['height']*y/1088)
    target.scroll_into_view_if_needed()
    point(254,774);point(931,460);point(525,555)
    expect(tool.locator('.as-err')).to_be_visible()
    check('Invalid third point cannot be confirmed',not main.count())
    point(656,336)
    expect(target.locator('line')).to_have_count(2)
    custom=lines(target)
    main.tap()
    placed()
    page.evaluate('window.dispatchEvent(new Event("offline"))')
    expect(layer).to_have_count(0)
    check('Offline removes the overlay',not frame.evaluate('f=>f.inert'))
    saved=page.evaluate('key=>localStorage.getItem(key)',key)
    expect(axes.locator('line')).to_have_count(2)
    check('Custom alignment used automatically after returning',saved and saved!=before and custom!=preset and lines(axes)==custom)
    main.tap()
    placed()
    check('One tap preserves custom points',page.evaluate('key=>localStorage.getItem(key)',key)==saved)
    page.evaluate("""Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'))""")
    expect(layer).to_have_count(0)
    page.evaluate("delete document.hidden")
    check('Leaving the foreground requires recheck',len(hits)==1 and not layer.count())
    main.tap()
    placed()
    frame.evaluate("el=>el.dispatchEvent(new Event('load'))")
    expect(layer).to_have_count(0)
    check('Frame navigation cancels overlay',not frame.evaluate('el=>el.inert'))
    main.tap()
    placed()
    airport=page.locator('[data-work-tools] select.v2-select')
    airport.select_option('CYYZ')
    expect(layer).to_have_count(0)
    expect(tool).to_contain_text('CYYZ')
    check('No automatic placement without a profile',not axes.count() and not tool.locator('.as-frame-edit').count())
    expect(panel.locator('.as-corners i')).to_have_count(4)
    tool.locator('.as-align-manual').tap()
    expect(target).to_be_visible()
    check('Changing airport drops overlay and CYUL markers',not main.count() and not target.locator('circle').count())
    panel.locator('header .icon-btn').last.tap()
    expect(frame).to_have_count(0)
    check('Closing the layer leaves the map usable',page.locator('.mapbox').is_visible() and page.evaluate('calls===0'))
    # The map's explicit NC-AirSit button now opens integrated mode directly on iPad.
    page.locator('[data-site-toggle]').tap()
    expect(panel.locator('.as-import')).to_be_visible()
    expect(btn).to_be_visible()
    board.scroll_into_view_if_needed()
    check('Direct iPad launch without a capture request',len(hits)==2 and page.evaluate('calls===0'))
    def import_view():
        expect(page.locator('.as-corners i')).to_have_count(4)
        expect(axes).to_have_count(0)
        board.scroll_into_view_if_needed()
        page.wait_for_function("""()=>document.querySelector('.as-plane').getBoundingClientRect().height>250""")
        sample=page.screenshot()
        panel.locator('input[type=file]').set_input_files({'name':'view.png','mimeType':'image/png','buffer':sample})
    import_view()
    expect(tool.locator('.as-err')).to_be_visible()
    check('Wrong runway pattern cannot be registered',not layer.count())
    airport.select_option('CYUL')
    expect(axes.locator('line')).to_have_count(2)
    tool.locator('.as-scan').tap()
    import_view()
    placed()
    expect(tool.locator('.as-save-scan')).to_be_visible()
    check('Automatic placement from the four marks preserves a previous profile',
          saved==page.evaluate('key=>localStorage.getItem(key)',key) and len(hits)==2)
    expect(panel.locator('.as-plane')).to_have_css('opacity','0.53')
    alignment()
    tool.locator('.as-save-scan').tap()
    expect(tool.locator('.as-save-scan')).to_have_count(0)
    check('Photo registration saved on request without image bytes',
          len(page.evaluate('key=>localStorage.getItem(key)',key))<1024 and page.evaluate('calls===0'))
    check('No page errors '+str(errors), not errors)
    ctx.close()

with sync_playwright() as p:
    webkit=os.environ.get('AS_WEBKIT')
    b=p.webkit.launch(executable_path=p.webkit.executable_path) if webkit else p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--no-sandbox'])
    run(b,1152,1536,False)
    run(b,820,1180,True)
    b.close()
