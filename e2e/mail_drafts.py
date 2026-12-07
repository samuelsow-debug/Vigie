"""Emails section checks in demo mode: GDP / GS notice, declared emergency, hub update. Usage: python3 e2e/mail_drafts.py [base_url]"""
import json, time, sys
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
def boot(page, **prefs):
    st={"state":{"prefs":{"demo":True,"lang":"fr","theme":"dark","view":"mail","timeMode":"utc",**prefs}},"version":2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
    page.goto(BASE+'/', wait_until='networkidle'); time.sleep(1.2)
res=[]
def check(n,c,d=''):
    res.append(bool(c)); print('PASS' if c else 'FAIL', n, ('— '+str(d)) if d and not c else '')
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1440,'height':900}); errs=[]
    pg.on('pageerror', lambda e: errs.append(str(e)))
    boot(pg, mailGreeting='Good afternoon')
    body=lambda: pg.input_value('.mail-body')
    check('section opens', pg.locator('.mail').count()==1)
    check('no "kept program" button while no program has been entered in the GDP evaluation', pg.locator('[data-mail-kept]').count()==0)
    check('menu entry key 6', 'Courriels' in pg.inner_text('.nav'))
    pg.click('.mail-chips button:has-text("CYUL")'); pg.click('.mail-chips button:has-text("Tier 2")')
    for r in ['construction','staffing','volume']: pg.click(f'.mail-chips button:text-is("{r}")')
    pg.fill('#mail-from','1900'); pg.fill('#mail-to','2359'); pg.fill('#mail-rate','22')
    pg.click('button:has-text("Changement de taux")'); pg.fill('#mail-chg0','2000'); pg.fill('#mail-chgr0','26'); pg.fill('#mail-delay','33')
    exp='Good afternoon,\n\nDue to construction, staffing and volume, CYUL issued a GDP Tier 2 from 1900-2359z with a program rate of 22 for the first hour (1900-1959z), then 26 thereafter.\nAverage delays of 33 minutes advertised.'
    check('GDP email exact', body()==exp, body())
    check('GDP subject', pg.inner_text('.mail-subj output')=='CYUL GDP Tier 2 – 1900-2359z', pg.inner_text('.mail-subj output'))
    check('nothing missing', pg.locator('.mail-note.warn').count()==0)
    pg.screenshot(path='/tmp/v-gdp.png')
    pg.click('.mail-form .seg button:text-is("GS")')
    pg.fill('#mail-captured','15')
    check('GS email', 'CYUL issued a GS Tier 2 from 1900-2359z with 15 flights captured.' in body(), body())
    check('GS subject', pg.inner_text('.mail-subj output')=='CYUL GS Tier 2 – 1900-2359z')
    check('GS hides rate/delay', pg.locator('#mail-rate').count()==0 and pg.locator('#mail-delay').count()==0)
    pg.screenshot(path='/tmp/v-gs.png')
    # hand edit + rebuild
    pg.fill('.mail-body','edited'); pg.fill('#mail-captured','16')
    check('edit kept', body()=='edited')
    pg.click('button:has-text("Régénérer")'); check('rebuild', '16 flights captured' in body())
    # emergency
    pg.click('.panel-actions .seg button:has-text("Urgence")')
    pg.fill('#mail-cs','pvl7678'); pg.fill('#mail-type','dh8d'); pg.fill('#mail-orig','cyhz'); pg.fill('#mail-dest','cyyt')
    pg.fill('#mail-time','2120'); pg.click('.mail-chips button:text-is("a pressurization issue")')
    pg.fill('#mail-land','2205'); pg.fill('#mail-rwy','23')
    pg.click('.mail-chips button:has-text("Tour de")'); pg.click('.mail-chips button:text-is("JRCC Halifax")')
    exp2='Good afternoon,\n\nPVL7678 (DH8D) CYHZ–CYYT declared an emergency at 2120Z due to a pressurization issue. The flight crew elected to return to CYHZ, landing safely at 2205Z on RWY 23. No operational impact.\n\nJRCC Halifax and CYHZ Tower were notified. AVOPs advised.'
    check('emergency email', body()==exp2, body())
    check('emergency subject', pg.inner_text('.mail-subj output')=='PVL7678 EMERGENCY CYHZ–CYYT', pg.inner_text('.mail-subj output'))
    pg.screenshot(path='/tmp/v-emer.png', full_page=True)
    # hub
    pg.click('.panel-actions .seg button:has-text("hubs")')
    pg.click('button:has-text("Remplir les champs vides")'); time.sleep(.3)
    hb=body()
    check('hub fill from Vigie', hb.startswith('CYUL:\n• ') and 'AAR' in hb, hb[:300])
    pg.screenshot(path='/tmp/v-hub.png')
    check('draft kept in the browser', 'CYUL' in json.dumps(pg.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.mailHub")))
    # keyboard 6
    pg.click('.nav button:has-text("Carte")'); time.sleep(.5); pg.keyboard.press('6'); time.sleep(.4)
    check('key 6 opens Emails', pg.locator('.mail').count()==1)
    # phone + light
    m=b.new_page(viewport={'width':390,'height':844}); m.on('pageerror', lambda e: errs.append(str(e)))
    boot(m, theme='light', mailTab='emer')
    check('phone no sideways scroll', m.evaluate('document.documentElement.scrollWidth')<=390, m.evaluate('document.documentElement.scrollWidth'))
    m.screenshot(path='/tmp/v-phone.png')
    # the program kept in the GDP evaluation (invented: CYYZ 1800Z–2159Z, 36/36/40/44, Tier 1, advisory average 41 min) fills the notice
    pg2=b.new_page(viewport={'width':1440,'height':900}); pg2.on('pageerror', lambda e: errs.append(str(e)))
    kept={'CYYZ': {'start':'2026-12-01T18:00:00.000Z','end':'2026-12-01T22:00:00.000Z','rate':36,'byHour':{'2026-12-01T20:00:00.000Z':40,'2026-12-01T21:00:00.000Z':44},'tier':'Tier 1','scopeText':'CZY CZU','source':'fsm','fsmText':'','hasHeader':True,'mapping':None,
          'period':'prev','from':'2026-12-01T17:00:00.000Z','to':'2026-12-01T18:00:00.000Z','by':'arr','v':3,'delays':{},'emptyAsZero':False,'overrides':{},'programAt':'2026-12-01T17:50:00.000Z','adv':{'number':'078','proposed':False,'avg':41}}}
    boot(pg2, mailGreeting='Good afternoon', gdpEval=kept, lang='en')
    kb=pg2.locator('[data-mail-kept]')
    check('"Use the kept program (CYYZ)" offered once a program is kept', kb.count()==1 and kb.inner_text()=='Use the kept program (CYYZ)', kb.inner_text() if kb.count() else '')
    kb.click(); time.sleep(.3)
    exp2='Good afternoon,\n\nCYYZ issued a GDP Tier 1 from 1800-2159z with a program rate of 36 for the first two hours (1800-1959z), 40 from 2000-2059z, then 44 thereafter.\nAverage delays of 41 minutes advertised.'
    got=pg2.input_value('.mail-body')
    check('…it fills airport, tier, times, the rate of each period and the advisory average delay', pg2.input_value('#mail-apt')=='CYYZ' and pg2.input_value('#mail-from')=='1800' and pg2.input_value('#mail-to')=='2159' and pg2.input_value('#mail-rate')=='36' and pg2.input_value('#mail-delay')=='41' and '2000' in pg2.input_value('#mail-chg0') and 'CYYZ issued a GDP Tier 1 from 1800-2159z' in got and 'Average delays of 41 minutes advertised.' in got, got)
    check('the notice written from the kept program reads as expected', got==exp2, got)
    pg2.close()
    check('no page errors', not errs, errs)
    print(json.dumps({'pass': sum(res), 'fail': len(res) - sum(res)}))
    b.close()
