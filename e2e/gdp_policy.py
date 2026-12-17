"""Dated GDP checks with invented scopes, synthetic dispatch and FSM rows. No production services."""
import json, sys
from datetime import datetime, timedelta
from playwright.sync_api import sync_playwright
base = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
rev = dict(id='TEST-A', **{'from': '2026-11-30T12:00:00Z'}, until='2027-02-01T00:00:00Z',
           base=['CZY'], steps=[['ZBW'],['ZAA'],['ZBB'],['ZCC'],['ZDD']], extra='ZBW',
           target=[80,90], operators=['ABC','XYZ'],
           ul=dict(id='TEST-B', **{'from':'2026-11-30T09:00:00Z'}, until='2027-01-01T22:00:00Z',
                   north=55, one=['CZU','ZBW'], two=['CZU','ZBW','ZAA']))
start, end = '2026-12-18T17:00:00Z', '2026-12-18T20:00:00Z'
errors = []
def check(label, test):
    assert test, label
    print('PASS', label)

def open_page(icao, width, lang='en', mode='gdp', s=start, e=end):
    page = browser.new_page(viewport={'width':width, 'height':920})
    page.set_default_timeout(8000)
    page.clock.set_fixed_time(datetime.fromisoformat('2026-12-18T15:00:00+00:00'))
    page.on('pageerror', lambda er: errors.append(str(er)))
    model = dict(start=s, end=e, rate=18, byHour={}, popups=0, scopeText='CZU', tier='Tier 1', followTier=True)
    evaluation = dict(model, v=3, source='fsm', period='custom', **{'from':s}, to=e, by='arr',
                      fsmText='', hasHeader=True, mapping=None, delays={}, overrides={}, emptyAsZero=False)
    prefs = dict(lang=lang, view='demand', demo=True, timeMode='utc', demandSel=icao, demandMode=mode,
                 gdpForm={icao:model}, gdpEval={icao:evaluation})
    page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps({'state':{'prefs':prefs},'version':2}))+")")
    tiers = {icao:[['Tier 1','CZU'],['Tier 2','CZU ZZZ'],['Tier 2.11','CZU ZXX'],['ALL','ALL']]}
    page.route('**/api/tiers',lambda r:r.fulfill(json={'configured':True, 'tiers':tiers, 'update':rev}))
    page.goto(base+'/',wait_until='networkidle')
    page.locator('[data-open-scope]' if mode=='demand' else '.gdp-scope textarea').wait_for()
    return page

def fits(page):
    return page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
def scope(page):
    return page.locator('.gdp-scope textarea').input_value()
def tier(page):
    return page.locator('select').filter(has=page.locator('option[value="Tier 1"]'))
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for width, lang in [(1440,'en'),(820,'fr'),(390,'en')]:
        page = open_page('CYYZ',width,lang,mode='demand')
        page.locator('[data-open-scope]').click()
        page.locator('[data-comparison] summary').click()
        check(str(width)+' 7 options and old expansions removed', page.locator('[data-scenario]').count()==7 and '2.11' not in tier(page).inner_text())
        check('numerical estimates', page.locator('[data-scenario="Tier 2"] td').nth(1).inner_text() != '—')
        items=rev['base'][:]
        for i, step in enumerate([[]]+rev['steps']):
            items+=step
            name='Tier 2'+('.'+str(i) if i else '')
            page.locator('[data-scenario="'+name+'"] button').click()
            check(str(width)+' exact cumulative '+name,scope(page)==' '.join(items) and tier(page).input_value()==name and fits(page))
        if lang=='fr':
            check('FR comparison','Comparer les portées' in page.locator('[data-comparison]').inner_text())
        page.close()
        page=open_page('CYUL',width,lang)
        check(str(width)+' correct first tier',scope(page)==' '.join(rev['ul']['one']))
        page.locator('[data-dispatch] summary').click()
        field=page.locator('[data-flight-list]')
        apply=page.locator('[data-apply-exempt]')
        field.fill('ABC1 CYUL 1520 1720')
        check('south blocked',apply.is_disabled())
        field.fill('ABC1 CZZZ 1520 1720')
        check('unknown requires verification',apply.is_disabled() and page.locator('.scope-confirm').is_visible())
        field.fill('ABC1 CYGW 1520 1720\nXYZ2 CYVP 1540 1815\nOTH3 CYPX 1425 1730')
        apply.click()
        check('confirmed list and no storage leakage',page.locator('[data-clear-exempt]').is_visible() and page.evaluate("!JSON.stringify(localStorage).includes('ABC1')") and fits(page))
        tier(page).select_option('Tier 2')
        check('second tier and retained dispatch',scope(page)==' '.join(rev['ul']['two']) and 'XYZ2' in field.input_value())
        tier(page).select_option('ALL')
        check('ALL omits trial',page.locator('[data-dispatch]').count()==0 and scope(page)=='ALL')
        tier(page).select_option('Tier 1')
        page.locator('.gdp-scope textarea').fill('CZU')
        check('missing addition warning and invalid result suppressed',page.locator('[data-scope-guide] [role=alert]').is_visible() and not page.locator('.gdp-res').count())
        page.locator('.gdp-scope button').first.click()
        page.locator('.d-mode [role=tab]').nth(2).click()
        page.locator('.gde-paste').fill('ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY\nABC1\tCYGW\tCZU\t1720\t20\nXYZ2\tCYVP\tCZU\t1815\t60\nOTH3\tCYPX\tCZU\t1730\t15\nABC2\tCYQB\tCZU\t1740\t40')
        nums=lambda:[page.locator('[data-ge-kpi="'+k+'"] b').inner_text() for k in ('arr','cap','total')]
        check('evaluation counts arrivals, excludes only northern origins',nums()==['4','1','40'])
        page.locator('[data-dispatch] summary').click()
        check('shared in this program', 'XYZ2' in page.locator('[data-flight-list]').input_value())
        page.locator('[data-clear-exempt]').click()
        tier(page).select_option('ALL')
        check('ALL evaluation captures all four',nums()==['4','4','135'])
        page.close()
    page=open_page('CYUL',1024,s=rev['ul']['until'],e=(datetime.fromisoformat(rev['ul']['until'].replace('Z','+00:00'))+timedelta(hours=2)).isoformat())
    check('independent trial expiry',page.locator('[data-dispatch]').count()==0 and rev['extra'] in scope(page))
    page.close()
    page=open_page('CYVR',1024)
    check('other airports unchanged',page.locator('[data-scope-guide]').count()==0 and scope(page)=='CZU')
    check('no browser exceptions',not errors)
    browser.close()
