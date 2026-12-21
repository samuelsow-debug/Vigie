"""AirSit overlay. Uses fixtures only, no credentials or external requests."""
import json
import os
import sys
from datetime import datetime, timezone, timedelta
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
START = datetime(2026, 12, 17, 14, tzinfo=timezone.utc)
errors = []


def check(name, ok):
    assert ok, name
    print('PASS', name)


def context(b, w, h, lang):
    ctx = b.new_context(viewport={'width':w, 'height':h}, locale=lang, has_touch=w<1300)
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.fulfill(status=204, body=''))
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(5500)
    return ctx, page


def trial(b,w,h,lang):
    ctx,page = context(b,w,h,lang)
    urls = []
    page.on('request', lambda r: urls.append(r.url))
    page.add_init_script("localStorage.setItem('vigie.v1','preserve this workspace')")
    page.goto(BASE+'/?preview=airsit')
    expect(page.locator('.ac-airsit')).to_have_count(6)
    if w == 820:
        labels = page.locator('.ac-airsit .ac-l')
        check('Tablet labels are 14 px, clear of the aircraft and connected when displaced',
              labels.evaluate_all("""els => els.length === 6 && els.every(el => {
                const label = el.getBoundingClientRect(), marker = el.parentElement.getBoundingClientRect();
                const gap = Math.max(label.left - marker.right, marker.left - label.right,
                                     label.top - marker.bottom, marker.top - label.bottom);
                const adjacent = gap < 5 && Math.abs(label.top + label.height/2 - marker.top - marker.height/2) < 1;
                const style = getComputedStyle(el);
                return style.visibility === 'visible' && style.fontSize === '14px' && gap >= 4 &&
                  (adjacent || parseFloat(getComputedStyle(el, '::before').width) > 0);
              })"""))
    check(f'{w} demo starts isolated and flagged', page.locator('.demo-banner').is_visible() and
          page.locator('[data-airsit-state="sample"]').is_visible() and
          all(x.startswith('DEMO') for x in [x.strip() for x in page.locator('.ac-airsit .ac-l').all_text_contents()]))
    page.locator('.as-dep').click()
    expect(page.locator('.ac-airsit')).to_have_count(3)
    check(f'{w} departure filter',page.locator('.ac-airsit.ac-dep').count()==3)
    check(f'{w} blue departure markers and filter arrow',
          page.locator('.ac-airsit.ac-dep :is(svg, .as-dot)').evaluate_all("""els => els.length === 3 && els.every(el =>
            getComputedStyle(el)[el.matches('svg') ? 'fill' : 'backgroundColor'] === 'rgb(72, 191, 255)')""")
          and page.locator('.as-quick .as-dep span').evaluate('el => getComputedStyle(el).color') == 'rgb(72, 191, 255)')
    page.locator('.ac-airsit i').first.click()
    tip=page.locator('.ac-tip').first.inner_text()
    check(f'{w} tap shows correct source and observation time', 'DEMO' in tip and 'CYUL' in tip and 'kt' in tip
          and 'Z' in tip and 'Flightradar24' not in tip and 'ADS-B' not in tip)
    page.locator('.as-arr').click()
    expect(page.locator('.ac-airsit.ac-arr')).to_have_count(3)
    check(f'{w} arrival filter',page.locator('.ac-airsit.ac-dep').count()==0)
    page.locator('.as-arr').click()
    expect(page.locator('.ac-airsit')).to_have_count(6)
    page.locator('[data-work-tools] select').select_option('CYOW')
    page.locator('.as-badge').click()
    expect(page.locator('.as-panel')).to_contain_text('CYOW')
    check(f'{w} follows airport, localized controls', ('Départs' if lang=='fr' else 'Departures') in page.locator('.as-panel').inner_text())
    page.locator('[data-layer="airsit"] input').uncheck()
    expect(page.locator('.ac-airsit')).to_have_count(0)
    check(f'{w} layer off, existing workspace untouched', page.evaluate("localStorage.getItem('vigie.v1')")=='preserve this workspace')
    check(f'{w} no traffic service or NC-SPACES request in trial', not any('what=airsit' in u or 'what=traffic' in u or 'spaces.navcanada.ca' in u for u in urls))
    ctx.close()


def live(b):
    ctx,page=context(b,1366,900,'en')
    page.clock.install(time=START)
    page.clock.pause_at(START+timedelta(seconds=1))
    data={'version':2,'state':{'prefs':{'view':'map','lang':'en','demo':False,'refreshSec':0},
          'layerPrefs':{'on':{'traffic':True,'airsit':True},'traffic':{'trail':0},'panel':False,'base':'aviation',
                        'view':{'lat':45.47,'lon':-73.74,'zoom':9}}}}
    page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(data))+")")
    state={'mode':'off','hits':0}
    row={'h':'abc123','c':'TRACK1','a':4000,'lat':45.53,'lon':-73.9,'gs':220,'trk':35,'src':'NC-AirSit',
         'origin':'CYOW','destination':'CYUL','t':'A320','r':None,'em':None,'sq':None,'age':None,'vr':None}

    def api(route):
        url=urlparse(route.request.url)
        q=parse_qs(url.query)
        key=q.get('what',[''])[0]
        now=page.evaluate('Date.now()')
        if key=='airsit':
            state['hits']+=1
            body={'status':state['mode']}
            if state['mode']=='ok':
                body['snapshot']={'observed':now,'aircraft':[{**row,'observed':now-27500}]}
        elif key=='traffic':
            body={'configured':True,'fetchedAt':datetime.fromtimestamp(now/1000,timezone.utc).isoformat(),
                  'area':{k:float(q[k][0]) for k in ['lat','lon','r']},
                  'ac':[{**row,'c':'ADSB1','src':'adsb_icao'},{**row,'h':'abc222','c':'ADSB2','src':'mlat','lat':45.37}],
                  'total':2,'source':'adsb.lol'}
        elif url.path=='/api/demand':
            body={'airports':{}}
        else:
            body={'ok':True,'version':'test','sources':[],'stations':{},'perSite':{},'notams':[],'layers':[]}
        route.fulfill(status=200, content_type='application/json',body=json.dumps(body))
    page.route('**/api/**',api)
    page.goto(BASE+'/',wait_until='networkidle')
    page.clock.run_for(250)
    expect(page.locator('[data-airsit-state=off]')).to_have_count(1)
    expect(page.locator('.ac')).to_have_count(2)
    check('No configured feed keeps ADS-B visible without simulated positions',page.locator('.ac-airsit').count()==0)
    page.locator('.as-badge').click()
    page.clock.run_for(80)
    check('Demo opens in separate tab and NC-SPACES uses its own URL',page.locator('.as-panel a').first.get_attribute('target')=='_blank'
          and page.locator('.as-panel a').last.get_attribute('href')=='https://spaces.navcanada.ca/workspace/airsit')
    page.locator('.as-panel').get_by_role('button',name='AirSit beside Vigie').click()
    expect(page.locator('.as-site')).to_be_visible()
    check('Disconnected layer opens website choices without contacting the provider',not page.locator('.as-site iframe').count())
    page.locator('[data-site-toggle]').click()
    page.locator('[data-layers-btn]').click()
    switch=page.locator('[data-layer=airsit] input')
    switch.uncheck()
    state['mode']='ok'
    switch.check()
    expect(page.locator('.ac-airsit')).to_have_count(1)
    check('Only the matching ADS-B track is suppressed',page.locator('.ac').count()==2 and page.locator('[data-ac=ADSB2]').count()==1)
    page.locator('.as-dep').click()
    expect(page.locator('[data-ac=ADSB1]')).to_have_count(1)
    check('Filtered-out replacement restores ADS-B',page.locator('.ac-airsit').count()==0)
    page.locator('.as-dep').click()
    page.clock.run_for(3000)
    expect(page.locator('[data-airsit-state=expired]')).to_have_count(1)
    check('Expired track clears before next poll and restores ADS-B',page.locator('.ac-airsit').count()==0 and page.locator('.ac').count()==2)
    state['mode']='error'
    page.clock.run_for(8000)
    expect(page.locator('[data-airsit-state=error]')).to_have_count(1)
    check('An error never replaces tracks with samples',page.locator('.ac-airsit').count()==0)
    state['mode']='ok'
    page.clock.run_for(10000)
    expect(page.locator('.ac-airsit')).to_have_count(1)
    switch.uncheck()
    n=state['hits']
    page.clock.run_for(13000)
    check('No polling after layer disabled',n==state['hits'] and page.locator('.ac-airsit').count()==0)
    check('Positions never stored in persistent preferences','TRACK1' not in page.evaluate("localStorage.getItem('vigie.v1')"))
    ctx.close()


with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'),args=['--no-sandbox'])
    for args in [(1366,900,'en'),(820,1180,'fr'),(390,844,'en')]:
        trial(browser,*args)
    live(browser)
    browser.close()
    check('No page errors',not errors)
