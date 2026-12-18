"""Airport weather detail using simulated weather and sensor reports. No external requests."""
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
webkit = bool(os.getenv('AS_WEBKIT'))
def stamp(minutes):
    return (datetime.now(timezone.utc)-timedelta(minutes=minutes)).isoformat(timespec='milliseconds').replace('+00:00','Z')

def run(browser, width, lang):
    fx = json.loads(subprocess.check_output(['node','--import','tsx','e2e/feed_fixture.ts','CYUL']))
    station = fx['wx']['stations']['CYUL']
    metar = station['metar']
    metar.update(time=stamp(26), wind=dict(dir=130, speed=5, gust=None, variable=False, calm=False))
    metar['raw'] = metar['raw'].replace('16007KT','13005KT')
    atis = fx['atis']['stations']['CYUL']['bulletins'][0]
    atis.update(arrRunways=['24R'], depRunways=['24L'], broadcastTime=stamp(9))
    wind = {'station':'CYUL','runways':['06L','06R','24L','24R'],'observedAt':stamp(1),
            'from':140,'speedKt':8,'gustKt':None,'reference':'M'}
    report = dict(icao='CYUL',winds=[wind],aids=[],rvr=[])
    feed = dict(configured=True,aeroView=True,airports=dict(CYUL=report))
    errors = []
    def answer(r):
        url = urlsplit(r.request.url)
        if url.netloc != urlsplit(base).netloc: r.abort()
        elif 'what=airfield' in url.query: r.fulfill(json=feed)
        elif 'what=advisories' in url.query: r.fulfill(json=dict(health='ok',date=stamp(0)[:10],checked=stamp(0),reports=[],gaps=[],notices=[]))
        elif url.path.startswith('/api/'): r.fulfill(json=fx.get(url.path.split('/')[-1],{'configured':False,'layers':[]}))
        else: r.continue_()
    page = browser.new_page(viewport=dict(width=width,height=1536 if width>900 else 1180),is_mobile=True,has_touch=True,device_scale_factor=2)
    page.set_default_timeout(6500)
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.route('**/*',answer)
    prefs = dict(view='wx',airports=['CYUL'],selected='CYUL',lang=lang,theme='dark',demo=False,
                 experience='essential',refreshSec=0,wxTab='metar',wxLayout='cards',magnetic=True,sidebar=False)
    page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps({'version':2,'state':{'prefs':prefs}}))+")")
    page.goto(base,wait_until='networkidle')
    detail = page.locator('.wxd')
    if not detail.is_visible(): page.locator('.wxcard').first.tap()
    rose = detail.locator('.cond-wind')
    bar = detail.locator('.xw-bar')
    tabs = detail.locator('.pill-tabs [role=tab]')
    def refresh():
        page.evaluate("window.dispatchEvent(new Event('vigie-refresh-field'))")
    def output(text):
        print('PASS',width,lang,text,flush=True)
    expect(rose).to_be_visible()
    expect(rose).to_have_attribute('data-wind-source','AeroView')
    expect(rose.locator('.wind-big')).to_contain_text('140°M 8')
    expect(rose).to_contain_text(wind['observedAt'][11:16].replace(':','')+'Z')
    expect(bar).to_contain_text('AeroView')
    expect(bar.locator('.val')).to_contain_text('8')
    expect(tabs.first).to_have_text('AeroView')
    expect(detail.locator('.raw').first).to_contain_text('13005KT')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    output('CYUL sensor rose and crosswind, separate METAR, no overflow')
    if os.getenv('WX_SHOTS'):
        detail.screenshot(path=os.getenv('WX_SHOTS')+str(width)+'.png',scale='css')
    tabs.nth(1).tap()
    expect(rose).to_have_attribute('data-wind-source','TAF')
    expect(bar).to_contain_text('TAF')
    taf_text = rose.inner_text()
    wind.update(speedKt=20,gustKt=29)
    refresh()
    expect(page.locator('[data-current-wind=CYUL]').first).to_contain_text('G29')
    assert rose.inner_text()==taf_text
    output('TAF wind stays independent when the sensor updates')
    tabs.first.tap()
    expect(rose).to_contain_text('20G29')
    expect(bar.locator('.val')).to_contain_text('G29')
    wind['runways']=['24R']
    report['winds'].append({**wind,'runways':['24L'],'station':'South','from':245,'speedKt':12,'gustKt':None})
    refresh()
    bar.tap()
    table=detail.locator('.xw-drop .xwtab')
    expect(table).to_contain_text('South')
    expect(table.locator('tbody tr').first.locator('td').nth(4)).to_contain_text('29')
    table.locator('tbody tr').last.tap()
    expect(rose).to_contain_text('245°M 12')
    expect(detail.locator('.xw-drop .windtxt')).to_contain_text(['245°M','245°M'])
    expect(bar.locator('.val')).to_contain_text('G29')
    output('distinct stations, runway selection, gusts and worst active crosswind')
    report['winds'][1]['observedAt']=stamp(6)
    refresh()
    expect(rose).to_have_attribute('data-wind-source','METAR')
    expect(rose).to_contain_text('METAR de secours' if lang=='fr' else 'METAR backup')
    expect(bar).to_contain_text('AeroView')
    wind['observedAt']=stamp(5)
    refresh()
    expect(bar).to_contain_text('METAR')
    expect(rose.locator('.wind-big')).to_contain_text('144°M 5')
    output('per-end expiry then full METAR backup')
    report['winds']=[{**wind,'observedAt':stamp(1),'runways':['24L','24R']}]
    refresh()
    expect(rose).to_have_attribute('data-wind-source','AeroView')
    feed['configured']=False
    refresh()
    expect(rose).to_have_attribute('data-wind-source','METAR')
    panel=detail.locator('[data-airfield=CYUL]')
    panel.locator('.af-summary').tap()
    panel.locator('[data-field-example]').tap()
    expect(panel).to_have_attribute('data-mode','example')
    expect(rose).to_have_attribute('data-wind-source','METAR')
    assert not errors, errors
    output('sensor recovery, feed outage and isolation of examples')
    if width == 1152:
        station['metar']=None
        station['recent']=[]
        feed['configured']=True
        page.reload(wait_until='networkidle')
        if not detail.is_visible(): page.locator('.wxcard').first.tap()
        expect(rose).to_have_attribute('data-wind-source','AeroView')
        expect(rose).to_contain_text('20G29')
        expect(bar).to_contain_text('AeroView')
        assert not errors, errors
        output('AeroView remains visible during a METAR outage')
    page.close()

with sync_playwright() as p:
    b = p.webkit.launch(executable_path=p.webkit.executable_path) if webkit else p.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'),args=['--no-sandbox'])
    for width,lang in [(1152,'en'),(820,'fr'),(390,'en')]:
        run(b,width,lang)
    b.close()
