"""Follow-up questions in both views. All weather, demand and model responses are fixtures."""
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
    b=pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'),args=['--no-sandbox'])
    for width,lang in [(1440,'en'),(820,'fr'),(390,'en')]:
        pg=b.new_page(viewport={'width':width,'height':990},has_touch=width<1000)
        pg.set_default_timeout(5500)
        pg.on('pageerror',lambda e:errors.append(str(e)))
        st=dict(prefs=dict(view='wx',wxTab='disc',wxLayout='cards',lang=lang,theme='light' if lang=='fr' else 'dark',
            selected='CYUL',refreshSec=0,demo=False,airports=['CYUL','CYYZ','CYYC','CYVR'],demandSel='CYUL',demandMode='check',
            atisOrder=['arinc','retired'],atisSources={'retired':True,'arinc':True}))
        pg.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(dict(state=st,version=2)))+")")
        pg.add_init_script("window.__clip=[];Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>{window.__clip.push(t);return Promise.resolve()}}})")
        sent=[]
        providers=[]
        parked=[]
        def serve(route):
            url=urlsplit(route.request.url)
            if url.netloc!=urlsplit(BASE).netloc: route.abort()
            elif 'what=advisories' in url.query: route.fulfill(json=dict(date=stamp(0)[:10],health='ok',checked=stamp(0),gaps=[],reports=[],notices=[]))
            elif 'what=atfm' in url.query: route.fulfill(json=atfm)
            elif 'what=assess' in url.query or 'what=wxdisc' in url.query:
                providers.append(route.request.headers.get('x-vigie-ai'))
                body=route.request.post_data_json
                if 'inquiry' not in body:
                    route.fulfill(content_type='text/plain',body='## Summary\nOriginal briefing')
                else:
                    sent.append(body)
                    q=body['inquiry']['question']
                    if q=='wait': parked.append(route)
                    elif q=='limit': route.fulfill(status=429,json=dict(error='limit'))
                    elif q=='budget': route.fulfill(status=402,json=dict(error='budget'))
                    else: route.fulfill(json=dict(answer='Réponse de test.' if lang=='fr' else 'Simulated response to the test question.',at=stamp(len(sent))))
            elif url.path.startswith('/api/'): route.fulfill(json=fx.get(url.path.split('/')[-1],{'configured':False,'layers':[]}))
            else: route.continue_()
        pg.route('**/*',serve)
        pg.goto(BASE,wait_until='networkidle')
        loc=pg.locator
        def fits():
            return pg.evaluate("document.documentElement.scrollWidth<=innerWidth+1 && [...document.querySelectorAll('.aq,.aq-form,.aq-turn')].every(e=>e.scrollWidth<=e.clientWidth+1)")
        if not loc('[data-wd]').is_visible(): loc('.wxcard').filter(has_text='CYUL').first.click()
        aq=loc('[data-questions]')
        box=aq.locator('textarea')
        ask=aq.locator('[data-ask-send]')
        answer=aq.locator('[aria-live=polite] article')
        expect(box).to_be_visible()
        check(str(width)+' prompt fits and requires input', ask.is_disabled() and not sent and box.evaluate('e=>e.clientHeight>=34') and fits())
        box.click()
        expect(aq.locator('.aq-suggestions button')).to_have_count(3)
        if os.getenv('VIGIE_TEST_SCREENSHOTS'): aq.screenshot(path='/tmp/shots/aq-wx-'+str(width)+'.png')
        suggestion=aq.locator('.aq-suggestions button').first
        if width<1000: suggestion.tap()
        else: suggestion.click()
        check('suggestions editable in selected language',not sent and 'IFR' in box.input_value() and (lang!='fr' or 'Quand' in box.input_value()))
        ask.click()
        expect(answer).to_be_visible()
        first=sent[-1]
        check('direct weather question with scope, no generated brief required',first['lang']==lang and first['icao']=='CYUL' and first['context']['runways'] and first['from']<first['to'] and first['inquiry']['history']==[] and 'reference' not in first['inquiry'] and fits())
        loc('[data-wd-go]').click()
        expect(loc('[data-wd-foot]')).to_be_visible()
        box.fill('test follow-up')
        box.press('Enter')
        expect(answer.locator('strong')).to_have_text('test follow-up')
        check('follow-up references correct exchange and discussion',len(sent[-1]['inquiry']['history'])==1 and 'Original' in sent[-1]['inquiry']['reference']['text'])
        loc('[data-wd-copy]').click()
        check('briefing copy isolated from questions', 'Original' in pg.evaluate('window.__clip.at(-1)') and 'test follow-up' not in pg.evaluate('window.__clip.at(-1)'))
        loc('.wd-period [role=radio]').first.click()
        expect(answer).to_have_count(0)
        box.fill('limit')
        ask.click()
        expect(aq.locator('[role=alert]')).to_be_visible()
        check('period resets context, rate limit preserves draft',not sent[-1]['inquiry']['history'] and box.input_value()=='limit')
        box.fill('wait')
        ask.click()
        expect(aq.locator('[data-ask-stop]')).to_be_visible()
        aq.locator('[data-ask-stop]').click()
        check('stop restores input',box.input_value()=='wait' and ask.is_enabled())
        pg.evaluate('document.activeElement.blur()')
        pg.keyboard.press('4')
        expect(loc('[data-cc-ask]')).to_be_enabled()
        check('no automatic briefings, only explicit OpenAI requests',providers==['openai']*(len(sent)+1))
        loc('[data-cc-ask]').click()
        expect(loc('[data-cc-brief-text]')).to_contain_text('Original')
        expect(aq).to_have_attribute('data-questions','assess')
        box.fill('How long would recovery take?')
        ask.click()
        expect(answer).to_be_visible()
        item=sent[-1]
        check('demand question has independent history, check and reference',not item['inquiry']['history'] and item['check']['airport']=='CYUL' and len(item['check']['hours'])==6 and 'Original' in item['inquiry']['reference']['text'] and fits())
        if os.getenv('VIGIE_TEST_SCREENSHOTS'): aq.screenshot(path='/tmp/shots/aq-cap-'+str(width)+'.png')
        for i in range(4):
            box.fill('Alternative '+str(i))
            ask.click()
            expect(answer.locator('strong')).to_have_text('Alternative '+str(i))
        check('three exchanges maximum, private session',len(sent[-1]['inquiry']['history'])==3 and 'Alternative' not in pg.evaluate("localStorage.getItem('vigie.v1')") and fits())
        def select_provider(name):
            button=loc('.side-foot button').filter(has_text='Paramètres' if lang=='fr' else 'Settings')
            if not button.is_visible() or not button.evaluate('e=>e.getBoundingClientRect().left>=0'):
                loc('[aria-controls=sidebar]').click()
            button.click()
            loc('.ai-settings').get_by_role('radio',name=name).check()
            pg.keyboard.press('Escape')
            expect(aq).to_have_attribute('data-ai-provider',name.lower())
        check('default provider on every briefing and question',set(providers)=={'openai'})
        box.fill('budget')
        count=len(providers)
        select_provider('Claude')
        expect(answer).to_have_count(0)
        expect(loc('[data-cc-brief-text]')).to_have_count(0)
        check('switch keeps unsent input and costs nothing',box.input_value()=='budget' and len(providers)==count)
        ask.click()
        expect(aq.locator('[role=alert]')).to_contain_text('budget')
        check('budget block keeps the question, no retry or fallback',box.input_value()=='budget' and providers[count:]==['claude'])
        box.fill('Claude question')
        ask.click()
        expect(answer.locator('strong')).to_have_text('Claude question')
        check('no OpenAI briefing or exchanges sent to Claude',providers[-1]=='claude' and not sent[-1]['inquiry']['history'] and 'reference' not in sent[-1]['inquiry'])
        select_provider('OpenAI')
        expect(answer.locator('strong')).to_have_text('Alternative 3')
        expect(loc('[data-cc-brief-text]')).to_contain_text('Original')
        check('OpenAI state restored without another generation',providers[count:]==['claude','claude'])
        aq.locator('[data-ask-clear]').click()
        expect(answer).to_have_count(0)
        check('clear leaves original briefing', 'Original' in loc('[data-cc-brief-text]').inner_text())
        for route in parked: route.abort()
        pg.unroute_all(behavior="ignoreErrors")
        pg.close()
    b.close()
check('no client errors',not errors)
