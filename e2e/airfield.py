"""RVR, wind and NAVAID preview with simulated responses only. No observation leaves this browser."""
import json, os, subprocess, sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

BASE=sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8787'
fx=json.loads(subprocess.check_output(['node','--import','tsx','e2e/feed_fixture.ts','CYUL,CYYZ,CYYC,CYVR']))
now=datetime.now(timezone.utc)
def stamp(minutes):
    return (now-timedelta(minutes=minutes)).isoformat(timespec='milliseconds').replace('+00:00','Z')
def check(label, valid):
    assert valid,label
    print('PASS',label)
def field():
    return dict(icao='CYUL',rvr=[dict(runway='06L',observedAt=stamp(3),ft=['6000+',None,'<600'])],
        winds=[dict(station='Test North',runways=['06L','06R'],from_=210,speedKt=14,gustKt=22,observedAt=stamp(1),reference='M')],
        aids=[dict(runway='06L',observedAt=stamp(2),status=dict(LOC='operational',GP='notInUse',DME='unknown'))])
b0=fx['atis']['stations']['CYUL']['bulletins'][0]
b0['broadcastTime']=stamp(10)
fx['wx']['stations']['CYUL']['metar']['time']=stamp(15)
errors=[]
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'),args=['--no-sandbox'])
    for width,lang,theme in [(1440,'en','dark'),(820,'fr','light'),(390,'en','dark')]:
        page=browser.new_page(viewport={'width':width,'height':1000},has_touch=width<1000)
        page.set_default_timeout(5500)
        page.on('pageerror',lambda e:errors.append(str(e)))
        prefs=dict(view='ops',airports=['CYUL','CYYZ','CYYC','CYVR'],selected='CYUL',demandSel='CYUL',lang=lang,theme=theme,
            demo=False,experience='essential',refreshSec=0,wxTab='metar',wxLayout='cards',magnetic=True)
        page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps({'version':2,'state':{'prefs':prefs}}))+")")
        obs=field()
        obs['winds'][0]['from']=obs['winds'][0].pop('from_')
        obs['winds'][0]['peaks']={'06L':{'crossKt':12,'tailKt':8}}
        feed={'configured':True,'aeroView':True,'airports':{'CYUL':obs}}
        def answer(route):
            url=urlsplit(route.request.url)
            if url.netloc!=urlsplit(BASE).netloc:route.abort()
            elif 'what=airfield' in url.query:route.fulfill(json=feed)
            elif 'what=advisories' in url.query:route.fulfill(json={'date':stamp(0)[:10],'health':'ok','checked':stamp(0),'gaps':[],'reports':[],'notices':[]})
            elif url.path.startswith('/api/'):route.fulfill(json=fx.get(url.path.split('/')[-1],{'configured':False,'layers':[]}))
            else:route.continue_()
        page.route('**/*',answer)
        page.goto(BASE,wait_until='networkidle')
        panel=page.locator('[data-airfield="CYUL"]')
        def press(key):
            page.evaluate('document.activeElement.blur()')
            page.keyboard.press(key)
        def fits():
            return panel.evaluate("e=>e.scrollWidth<=e.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1")
        expect(panel).to_have_attribute('data-mode','feed')
        brief=panel.locator('[data-rvr-summary]')
        expect(brief).to_be_visible()
        check('all active ends and RVR positions visible before expanding', all(x in brief.inner_text() for x in ('06L','06R','>6000','<600')) and brief.locator('.af-positions > span').count()==3 and fits())
        if os.getenv('VIGIE_TEST_SCREENSHOTS'):panel.screenshot(path='/tmp/shots/brief-'+str(width)+'.png')
        panel.locator('.af-summary').click()
        expect(brief).to_have_count(0)
        first=panel.locator('[data-end="06L"]')
        expect(first).to_contain_text('Test North')
        check(str(width)+' configuration filters and shows station, gust, thresholds',panel.locator('[data-end]').count()==2 and
            'G22' in first.inner_text() and '>6000' in first.inner_text() and '<600' in first.inner_text() and fits())
        check('status is explicit text',first.locator('[data-state=notInUse]').count()==1 and first.locator('[data-state=unknown]').count()==1)
        check('missing positions are blank, never mirrored',panel.locator('[data-end="06R"] .af-rvr .af-digit').count()==0)
        if os.getenv('VIGIE_TEST_SCREENSHOTS'):panel.screenshot(path='/tmp/shots/field-'+str(width)+'.png')
        panel.locator('[data-all-ends]').click()
        check('all ends available',panel.locator('[data-end]').count()==4 and fits())
        panel.locator('[data-all-ends]').click()
        obs['winds'][0]['observedAt']=stamp(7)
        press('r')
        expect(first.locator('.af-wind')).to_contain_text('METAR')
        check('old wind suppressed while RVR remains visible','Test North' not in first.inner_text() and '>6000' in first.inner_text())
        obs['winds'][0]['observedAt']=stamp(1)
        b0['arrRunways']=['24L']
        b0['depRunways']=['24R']
        press('r')
        expect(panel.locator('[data-end="24L"]')).to_be_visible()
        check('configuration follows change, no old RVR assigned',panel.locator('[data-end="06L"]').count()==0 and '>6000' not in panel.inner_text())
        b0['arrRunways']=['06L','06R']
        b0['depRunways']=['06L']
        b0['broadcastTime']=stamp(140)
        press('r')
        expect(panel.locator('[data-end]')).to_have_count(4)
        check('stale ATIS shows all ends',panel.locator('.src-warn').count()>0 and not panel.locator('.af-selected').count())
        panel.locator('.af-summary').click()
        expect(brief).to_be_visible()
        check('RVR remains visible without current ATIS', '>6000' in brief.inner_text() and '24L' in brief.inner_text() and fits())
        panel.locator('.af-summary').click()
        b0['broadcastTime']=stamp(10)
        press('r')
        expect(panel.locator('[data-end]')).to_have_count(2)
        press('2')
        if width<1000:page.locator('.wxcard').first.click()
        expect(page.locator('[data-current-wind=CYUL]').first).to_be_attached()
        expect(panel).to_be_visible()
        check('sensor in weather, METAR preserved', 'Test North' in page.locator('[data-current-wind=CYUL]').first.text_content())
        obs['winds'][0]['runways']=['06L']
        obs['winds'][0]['peaks']={'06L':{'crossKt':12,'tailKt':8}}
        obs['winds'].append({**obs['winds'][0], 'station':'Test South', 'runways':['06R'],'from':110, 'speedKt':9, 'gustKt':16})
        press('r')
        readings=page.locator('[data-current-wind=CYUL]').first
        expect(readings).to_contain_text('Test South')
        check('two station summary, magnetic', 'Test North' in readings.inner_text() and '210°M' in readings.inner_text() and '110°M' in readings.inner_text())
        panel.locator('.af-summary').click()
        expect(panel.locator('[data-end="06R"] .af-wind')).to_contain_text("Test South")
        check('wind components preserved alongside RVR and aids', '12 kt' in first.inner_text() and '8 kt' in first.inner_text() and '>6000' in first.inner_text() and first.locator('[data-state=notInUse]').count()==1 and fits())
        obs['rvr'][0]['observedAt']=stamp(13)
        obs['aids'][0]['observedAt']=stamp(13)
        press('r')
        expect(first.locator('.af-rvr .src-warn')).to_be_visible()
        check('runway data expires independently of wind','Test North' in first.inner_text() and '>6000' not in first.inner_text() and first.locator('[data-state=absent]').count()==3)
        obs['rvr'][0]['observedAt']=stamp(3)
        obs['aids'][0]['observedAt']=stamp(3)
        b0['arrRunways']=[]
        press('r')
        expect(readings.locator('.af-ends').first).to_have_text('Test North')
        check('departure-only ATIS uses station names without implying arrivals','Test South' in readings.inner_text() and '06L' not in readings.inner_text())
        b0['arrRunways']=['06L','06R']
        b0['broadcastTime']=stamp(150)
        press('r')
        expect(panel.locator('.af-selected')).to_have_count(0)
        check('stale ATIS preserves named wind observations', 'Test South' in readings.inner_text() and '06L' not in readings.inner_text())
        b0['broadcastTime']=stamp(10)
        obs['winds'][1]['observedAt']=stamp(7)
        press('r')
        expect(readings).to_contain_text('METAR')
        check('individual fallback on one end', 'Test North' in readings.inner_text() and 'Test South' not in readings.inner_text())
        obs['winds'][1]['observedAt']=stamp(1)
        obs['winds'][1]['runways']=['06L']
        press('r')
        expect(panel).to_have_attribute('data-mode','failed')
        check('ambiguous station mappings suppressed',panel.locator('[data-end]').count()==0)
        obs['winds']=field()['winds']
        obs['winds'][0]['from']=obs['winds'][0].pop('from_')
        press('r')
        expect(page.locator('[data-current-wind=CYUL]').first).to_be_attached()
        press('4')
        expect(panel).to_be_visible()
        panel.locator('.af-summary').click()
        expect(first).to_contain_text('Test North')
        check('demand has automatic RVR and NAVAIDs without overflow','>6000' in first.inner_text() and first.locator('[data-state=notInUse]').count()==1 and fits())
        feed.update(configured=False,airports={})
        press('r')
        expect(panel).to_have_attribute('data-mode','offline')
        panel.locator('[data-field-example]').click()
        expect(panel).to_have_attribute('data-mode','example')
        check('simulation visibly isolated', 'SIMULATION' in panel.inner_text() and fits())
        panel.locator('.af-summary').click()
        expect(panel).to_have_attribute('data-mode','offline')
        panel.locator('.af-summary').click()
        check('closing removes simulated observations',panel.locator('[data-end]').count()==0)
        panel.locator('[data-field-entry]').click()
        check('manual form fits',fits())
        panel.locator('[name=A]').fill('6000+')
        panel.locator('[name=time]').fill('2999')
        panel.locator('[type=submit]').click()
        expect(panel.get_by_role('alert')).to_be_visible()
        panel.locator('[name=time]').fill(datetime.now(timezone.utc).strftime('%H%M'))
        panel.locator('[name=LOC]').select_option('notApplicable')
        panel.locator('[type=submit]').click()
        expect(panel).to_have_attribute('data-mode','local')
        check('local readings and source status', '>6000' in panel.inner_text() and panel.locator('[data-state=notApplicable]').count()==1)
        press('1')
        expect(panel).to_have_attribute('data-mode','local')
        panel.locator('.af-summary').click()
        panel.locator('[data-field-clear]').click()
        expect(panel).to_have_attribute('data-mode','offline')
        check('session-only observation cleared across views', '6000' not in panel.inner_text() and fits())
        page.close()
    browser.close()
    check('no application errors',not errors)
