"""Check ATIS source selection on the four hub cards using synthetic reports only."""
import json,os,subprocess,sys
from datetime import datetime,timedelta,timezone
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
now=datetime.now(timezone.utc)
def stamp(mins):
    return (now-timedelta(minutes=mins)).isoformat(timespec='milliseconds').replace('+00:00','Z')
base=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
aps=['CYUL','CYYZ','CYYC','CYVR']
fx=json.loads(subprocess.check_output(['node','--import','tsx','e2e/feed_fixture.ts',','.join(aps)]))
a=fx['atis']
a['sources']=[dict(source=provider,configured=True,requested=True) for provider in ['aeroview','arinc']]
runways={'CYUL':('06L','24L'),'CYYZ':('06L','24L'),'CYYC':('17L','35R'),'CYVR':('08L','26R')}
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/google-chrome'),args=['--no-sandbox'])
    p=b.new_page(viewport={'width':1440,'height':980})
    p.set_default_timeout(4300)
    p.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps({'version':2,'state':{'prefs':dict(view='ops',airports=aps,selected='CYUL',lang='en',demo=False,refreshSec=0,atisOrder=['arinc','retired'],atisSources={'arinc':True,'retired':True})}}))+")")
    seen=[]
    def serve(route):
        u=urlsplit(route.request.url)
        if u.netloc!=urlsplit(base).netloc:route.abort()
        elif u.path.startswith('/api/'):
            if u.path=='/api/atis': seen.append(u.query)
            route.fulfill(json=fx.get(u.path.split('/')[-1],dict(configured=False,layers=[])))
        else: route.continue_()
    p.route('**/*',serve)
    for phase in range(2):
        checks=[]
        for i,ap in enumerate(aps):
            baseline=fx['atis']['stations'][ap]['bulletins'][0]
            left,right=runways[ap]
            def bulletin(src,code,t,rwy):
                return dict(baseline,station=ap,headerStation=ap,stationMismatch=False,source=src,letter=code,kind='ARR',broadcastTime=stamp(t),retrievedAt=stamp(1 if src=='arinc' else 3),arrRunways=[rwy],depRunways=[],bothRunways=[],raw=ap+' ARR ATIS '+code+' LDG RWY '+rwy+'.')
            av=bulletin('aeroview','E',15,left)
            ar=bulletin('arinc','F',([33,11,15,8] if not phase else [7,41,10,14])[i],right)
            if i==3: ar.update(kind='DEP',arrRunways=[],depRunways=[right])
            if i==2 and phase: av.update(stationMismatch=True,headerStation='CYUL',broadcastTime=stamp(5))
            a['stations'][ap]=dict(bulletins=[ar,av] if phase else [av,ar],errors={},notes={})
            checks.append((ap,('ARINC','F') if ((phase==0 and i==1) or (phase and i in [0,2])) else ('AeroView','E')))
        p.goto(base,wait_until='networkidle')
        for ap,(provider,letter) in checks:
            ui=p.locator('#rw-'+ap+' .rwc-atis')
            expect(ui).to_contain_text('ATIS '+letter)
            assert provider in ui.text_content(), ui.text_content()
            field=p.locator('#rw-'+ap+' .rwc-field').first
            expect(field).to_contain_text(runways[ap][int(provider=='ARINC')])
            expect(field).not_to_contain_text(runways[ap][int(provider=='AeroView')])
            print('PASS',phase,ap,provider,letter)
        assert 'aeroview' in seen[-1] and 'arinc' in seen[-1] and 'retired' not in seen[-1]
    b.close()
