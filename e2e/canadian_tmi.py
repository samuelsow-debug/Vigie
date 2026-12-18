"""Synthetic airport programs and NOC outlook. Never contacts external services."""
import json, os, subprocess, sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

BASE=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
fx=json.loads(subprocess.check_output(['node','--import','tsx','e2e/feed_fixture.ts','CYUL,CYYZ,CYYC,CYVR']))
now=datetime.now(timezone.utc)
def stamp(m):
    return (now+timedelta(minutes=m)).isoformat(timespec='milliseconds').replace('+00:00','Z')
def check(label, condition):
    assert condition,label
    print('PASS',label)
def event(icao,kind,number,action='issued'):
    return dict(icao=icao,kind=kind,number=number,action=action,sent=stamp(-15),url='https://www.fly.faa.gov/adv/',
                start=stamp(-25),until=stamp(130),scope='TEST ONLY',rates=[24,24,30,30] if kind=='GDP' else [],
                reason='TEST CONDITION',extension='HIGH' if kind=='GS' else '',average=22,maximum=54,endsStop=False)
def report(code,kind,conditional=False):
    return dict(location=code,kind=kind,text=code+' '+kind,timed=True,conditional=conditional,start=stamp(-10),until=stamp(65))
def state():
    return dict(date=stamp(0)[:10],health='ok',checked=stamp(0),gaps=[],
                notices=[event('CYUL','GDP','001'),event('CYYZ','GS','002'),event('CYVR','GDP','003','proposed')],
                reports=[dict(number='004',sent=stamp(-14),url='https://www.fly.faa.gov/adv/',start=stamp(-25),until=stamp(80),
                              entries=[report('CZY','MIT'),report('CYVR','APREQ',True),report('CYYC','MINIT')])])
cells=dict(visual='35',vmc='32',imc='24',cat2='19',cat3='15')
atfm=dict(configured=True,data=dict(source='Test',rateNote='Test',
    airports={'CYUL':dict(name='Test',appendix='X',pages='1',headers={},thresholds={'visual':{'ceilFt':4000,'visSm':5},'vmc':{'ceilFt':2000,'visSm':3}},
    rows=[dict(id='DUAL',kind='dual',arr='06R/06L',dep='06L',cells=cells,cat23Raw='',use=[{'a':['06R','06L'],'d':['06L']}],note='')],notes=[],winter=[])},
    crosswind={'mats':dict(dry=22,wet=14,lowVisSm=2,lowVisRvrFt=4000,ref='Test',text=[]),'airports':{}},
    rules=dict(spikeRecoveryMin=15,holdMin=8,holdMax=18,apreqMaxDelayMin=26,apreqMaxConstraintMin=111,apreqLongAvgMin=14,
               sustainedMin=60,advisoryAirports=['CYUL'],delayReportMin=10),
    refs={},decisionFields=[],factors=[],matrix=[],excerpts={}))
errors=[]
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'),args=['--no-sandbox'])
    for width,lang in [(1440,'en'),(820,'fr'),(390,'en')]:
        data=state()
        sent=[]
        pg=b.new_page(viewport={'width':width,'height':930},has_touch=width<1000)
        pg.set_default_timeout(7000)
        pg.on('pageerror',lambda e:errors.append(str(e)))
        st=dict(prefs=dict(view='overview',lang=lang,refreshSec=0,demo=False,airports=['CYUL','CYYZ','CYYC','CYVR'],demandSel='CYUL'),
                layerPrefs={'on':{'airports':True,'runways':True},'base':'aviation'})
        pg.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(dict(state=st,version=2)))+")")
        def serve(route):
            url=urlsplit(route.request.url)
            if url.netloc!=urlsplit(BASE).netloc: route.abort()
            elif 'what=advisories' in url.query: route.fulfill(json=data)
            elif 'what=atfm' in url.query: route.fulfill(json=atfm)
            elif 'what=assess' in url.query:
                sent.append(route.request.post_data_json['check'])
                route.fulfill(content_type='text/plain; charset=utf-8',body='## TMI\nTest summary')
            elif url.path.startswith('/api/'): route.fulfill(json=fx.get(url.path.split('/')[-1],{'configured':False,'layers':[]}))
            else: route.continue_()
        pg.route('**/*',serve)
        pg.goto(BASE,wait_until='networkidle')
        loc=pg.locator
        def fits():
            return pg.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        expect(loc('[data-hub=CYUL] [data-live-tmi]')).to_have_text('GDP')
        expect(loc('[data-hub=CYYZ] [data-live-tmi]')).to_have_text('GS')
        check(str(width)+' proposed/conditional not active and centre not mapped to airport', not loc('[data-hub=CYVR] [data-live-tmi]').count() and fits())
        expect(loc('[data-national-tmi] summary')).to_contain_text('CZY MIT')
        loc('[data-national-tmi] summary').click()
        check('expanded national restrictions fit', 'CYVR APREQ' in loc('[data-national-tmi]').inner_text() and fits())
        loc('[data-hub=CYUL]').click()
        loc('[data-tmi-panel=CYUL] summary').click()
        check('airport details with source link', 'TEST CONDITION' in loc('[data-tmi-panel]').inner_text() and loc('[data-tmi-panel] a').count()>=3)
        pg.keyboard.press('Escape')
        pg.keyboard.press('1')
        expect(loc('#rw-CYUL [data-live-tmi]')).to_have_text('GDP')
        check('runway badge',fits())
        pg.keyboard.press('5')
        expect(loc('.ap-label.ap-tmi').filter(has_text='CYUL').first).to_contain_text('GDP')
        check('map shows only active locations',not loc('.ap-label.ap-tmi').filter(has_text='CYVR').count())
        pg.keyboard.press('4')
        expect(loc('[data-tmi-panel=CYUL]')).to_be_visible()
        loc('.d-mode [role=tab]').last.click()
        expect(loc('[data-cc-ask]')).to_be_enabled()
        check('no briefing until requested',not sent)
        loc('[data-cc-ask]').click()
        expect(loc('[data-cc-brief-text]')).to_contain_text('Test summary')
        check('published rates, overlapping hours and AADC conflict in briefing',
              sent[0]['canadianAdvisories']['aadcConflict'] and sent[0]['canadianAdvisories']['notices'][0]['programRates'][0]==24
              and sent[0]['hours'][0]['publishedPrograms'][0]['rate']==24 and sent[0]['hours'][0]['fsmAar']!=24)
        check('capacity check and rate annotation fit',fits() and loc('[data-published-program=GDP]').count()>0)
        data['notices']=[event('CYUL','GDP','005','cancelled')]
        pg.keyboard.press('r')
        expect(loc('[data-tmi-panel] summary')).to_contain_text('Annulé' if lang=='fr' else 'Cancelled')
        check('cancellation removes rate and invalidates old briefing without a second request',
              not loc('[data-published-program]').count() and not loc('[data-cc-brief-text]').count() and len(sent)==1)
        data['health']='stale'
        pg.keyboard.press('r')
        expect(loc('[data-tmi-panel]')).to_have_attribute('data-health','stale')
        check('stale source is explicit and has no active badge',not loc('[data-live-tmi]').count())
        pg.close()
    b.close()
    check('no uncaught application exceptions',not errors)
