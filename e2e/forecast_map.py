"""Run against Vite with simulated model and radar responses."""
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv)>1 else 'http://localhost:5173'
fx = json.loads(subprocess.check_output(['node','--import','tsx','e2e/feed_fixture.ts','CYUL,CYYZ']))
now = datetime.now(timezone.utc).replace(minute=0,second=0,microsecond=0)
run = int(now.timestamp()*1000)

def answer(route):
    url = urlsplit(route.request.url)
    query = parse_qs(url.query)
    if url.netloc != urlsplit(base).netloc:
        route.abort()
    elif query.get('what') == ['model']:
        code = query['icao'][0]
        samples = [dict(at=run+h*3600000,rate=h/100,types=[5]) for h in [3,6,384]]
        route.fulfill(json=dict(icao=code,model='gfs',samples=samples,run=run if code=='CYUL' else run-21600000))
    elif url.path == '/api/wms-times':
        times = dict(start=(now-timedelta(minutes=6)).isoformat(),end=now.isoformat(),step='PT6M')
        route.fulfill(json=dict(layers=[dict(layer='RADAR_1KM_RRAI',time=times)]))
    elif url.path.startswith('/api/'):
        route.fulfill(json=fx.get(url.path.split('/')[-1],{'configured':False}))
    else:
        route.continue_()

def check(browser,width):
    page = browser.new_page(viewport=dict(width=width,height=1000))
    page.set_default_timeout(9000)
    errors = []
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.route('**/*',answer)
    prefs = dict(view='wx',airports=['CYUL','CYYZ'],selected='CYUL',lang='en',theme='dark',demo=False,
                 experience='essential',refreshSec=0,wxTab='metar',wxLayout='cards',sidebar=False)
    page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps({'version':2,'state':{'prefs':prefs}}))+")")
    page.goto(base,wait_until='networkidle')
    if not page.locator('.wxd').is_visible():
        page.locator('.wxcard').first.click()
    page.get_by_role('tab',name='Models').first.click()
    page.get_by_text('Weather map & timeline').first.click()
    panel = page.locator('.mf-map').first
    slider = panel.get_by_role('slider')
    expect(slider).to_have_attribute('max','4')
    expect(panel.locator('.mf-pin.missing')).to_have_text('CYYZ')
    slider.press('Home')
    expect(panel).to_contain_text('Observed')
    slider.press('End')
    expect(panel).to_contain_text('3.84 mm/h')
    panel.get_by_text('Forecast start').click()
    panel.get_by_text('Play').click()
    expect(slider).to_have_value('4')
    expect(panel.get_by_text('Play')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    assert not errors, errors
    page.close()
    print('PASS',width)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/chromium'))
    for width in [1152,390]:
        check(browser,width)
    browser.close()
