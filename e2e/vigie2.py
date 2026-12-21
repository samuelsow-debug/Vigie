"""Vigie 2.0 cross-page workflows. All data is fictional. No credentials or live providers required."""
import copy
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8787'
STATE = "JSON.parse(localStorage.getItem('vigie.v1')).state"
errors = []

def check(name, condition):
    assert condition, name
    print('PASS', name)

def workspace(browser, size, feeds=None):
    w, h = size
    pg = browser.new_page(viewport={'width': w, 'height': h}, locale='en-CA', has_touch=w <= 1024,
                          bypass_csp=True)  # its wait conditions are evaluated as text; the policy has its own check (csp.py)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.set_default_timeout(8500)
    st = {'prefs': {'lang': 'en', 'view': 'overview', 'experience': 'essential',
                    'demo': feeds is None, 'refreshSec': 0, 'mailTab': 'hub'}}
    if feeds:
        st['prefs']['airports'] = ['CYUL', 'CYYZ']
    else:
        pg.clock.set_fixed_time(datetime(2026, 12, 17, 4, 13, tzinfo=timezone.utc))
        st['layerPrefs'] = {'on': {'airports': True, 'runways': True}, 'base': 'aviation',
                            'saved': [{'name': 'Original', 'on': {'airports': True}, 'kml': {}}]}
    pg.add_init_script(f"if(!localStorage.getItem('vigie.v1'))localStorage.setItem('vigie.v1',{json.dumps(json.dumps({'state': st, 'version': 2}))});")
    def serve(route):
        u = urlsplit(route.request.url)
        if u.netloc != urlsplit(BASE).netloc:
            route.abort()
        elif u.path.startswith('/api/'):
            route.fulfill(json=(feeds or {}).get(u.path.split('/')[-1], {'configured': False, 'layers': []}))
        else:
            route.continue_()
    pg.route('**/*', serve)
    pg.goto(BASE)
    expect(pg.locator('[data-hub=CYUL]')).to_contain_text('06L')
    return pg

def go(pg, key, selector):
    pg.evaluate("document.activeElement.blur()")
    pg.keyboard.press(key)
    expect(pg.locator(selector).first).to_be_visible()

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    for size in [(1440, 900), (820, 1180), (390, 844)]:
        page = workspace(browser, size)
        loc = page.locator
        print('Testing', size)
        modes = loc('.work-tools [role=radio]')
        expect(modes).to_have_count(0)
        check('National overview keeps Changes without a display mode', loc('[data-changes]').is_visible())
        loc('[data-changes]').click()
        loc('.change-sample input').check()
        expect(loc('.change-log li')).to_have_count(4)
        loc('.change-controls [role=radio]').first.click()
        expect(loc('.change-log li')).to_have_count(2)
        loc('.change-controls [role=radio]').last.click()
        loc('.change-controls [type=time]').fill('23:45')
        expect(loc('.change-hint')).to_contain_text('−1d 23:45Z')
        loc('.change-controls select').select_option('CYUL')
        expect(loc('.change-log li')).to_have_count(1)
        loc('.change-log li button').click()
        expect(loc('.ov-detail')).to_be_visible()
        check('Handover filters, UTC midnight, airport drill-down and example isolation',
              not page.evaluate(STATE + ".journal.entries.some(e=>e.id==='sample')"))
        loc('.ov-actions button').filter(has_text='NOTAM').click()
        expect(loc('#notams')).to_be_in_viewport()
        expect(loc('.tl-group[data-g=CYUL]')).to_have_count(1)
        check('NOTAM shortcut uses the selected airport', page.evaluate(STATE + '.prefs.notamScope') == 'selected')
        loc('.nt-ftoggle').click()
        expect(loc('.filters')).to_be_visible()
        go(page, '1', '#rw-CYUL')
        loc('[data-rw-more=CYUL]').click()
        expect(loc('[data-ils-toggle=CYUL]')).to_be_visible()
        loc('[data-rw-more=CYUL]').click()
        expect(loc('[data-ils-toggle=CYUL]')).to_have_count(0)
        loc('.work-tools [role=radio]').last.click()
        expect(loc('[data-ils-toggle=CYUL]')).to_be_visible()
        loc('.work-tools [role=radio]').first.click()
        check('Filters, airport tools and Advanced controls remain reachable', loc('[data-rw-more=CYUL]').is_visible())
        loc('.work-tools select').select_option('CYYZ')
        go(page, '2', '#wxlist')
        check('Runways to Weather selection and six prevailing TAF samples',
              'CYYZ' in loc('.wxcard.on').inner_text() and loc('.wxcard.on .wx-strip > span').count() == 6)
        modes.last.click()
        expect(loc('.wx-strip')).to_have_count(0)
        modes.first.click()
        expect(loc('.wxcard.on .wx-strip')).to_have_count(1)
        go(page, '4', '.d-mini.on')
        modes.last.click()
        expect(loc('[data-minis=full]')).to_be_visible()
        demand_tabs = loc('.d-mode [role=tab]')
        for i in (1, 2, 3):
            demand_tabs.nth(i).click()
            expect(modes).to_have_count(0)
        demand_tabs.first.click()
        expect(modes.last).to_have_attribute('aria-checked', 'true')
        modes.first.click()
        check('Modes change Weather and Demand and stay saved across the three specialist tabs',
              loc('[data-minis=slim]').is_visible())
        expect(loc('.d-mini.on')).to_contain_text('CYYZ')
        expect(loc('.v2-excess')).to_be_visible()
        loc('[data-dc-options]').click()
        expect(loc('[data-dc-options]')).to_have_attribute('aria-expanded', 'true')
        loc('.work-tools select').select_option('CYOW')
        expect(loc('.d-mini.on')).to_contain_text('CYOW')
        expect(loc('.v2-switch')).to_contain_text('temporarily')
        loc('.work-tools select').select_option('CYYT')
        expect(loc('.v2-switch')).to_contain_text('CYYT')
        loc('.d-mini').filter(has_text='CYVR').click()
        check('Capacity emphasis, temporary chart, visible fallback and selection in both directions',
              page.evaluate(STATE + '.prefs.selected') == 'CYVR' and page.evaluate(STATE + '.prefs.demandAirports') is None)
        go(page, '3', '.ol-card')
        modes.last.click()
        expect(loc('.ol-card .discussion[open]')).to_have_count(4)
        modes.first.click()
        expect(loc('.ol-card .discussion').first).not_to_have_attribute('open', '')
        loc('.ol-card .discussion summary').first.click()
        check('Four outlooks and expandable discussions', loc('.ol-card').count() == 4 and loc('.ol-card .discussion[open]').count() == 1)
        go(page, '5', '[data-presets]')
        expect(loc('.mapbox.map-aviation')).to_be_visible()
        check('Map canvas has a usable height and width', loc('.mapbox').evaluate('e => e.clientWidth>280 && e.clientHeight>300'))
        expect(modes).to_have_count(2 if size[0] >= 900 else 0)
        if size[0] >= 900:
            modes.last.click()
            expect(loc('[data-layers-btn]')).to_have_attribute('aria-expanded', 'true')
            page.set_viewport_size({'width': 899, 'height': size[1]})
            expect(modes).to_have_count(0)
            expect(loc('[data-layers-btn]')).to_have_attribute('aria-expanded', 'false')
            page.set_viewport_size({'width': size[0], 'height': size[1]})
            expect(loc('[data-layers-btn]')).to_have_attribute('aria-expanded', 'true')
            modes.first.click()
            expect(loc('[data-layers-btn]')).to_have_attribute('aria-expanded', 'false')
        loc('[data-layers-btn]').click()
        expect(modes).to_have_count(0)
        check('Map offers modes only when they control Layers', loc('.lp-body').is_visible())
        check('All map groups can scroll into the layer panel', loc('.lp-gh').evaluate_all("""els => els.length>2 && els.every(e => {
          e.scrollIntoView({block:'nearest', behavior:'instant'});
          const p=e.closest('.lp-body').getBoundingClientRect(), b=e.getBoundingClientRect();
          return b.top>=p.top-1 && b.bottom<=p.bottom+1 && b.right<=p.right+1 && b.left>=p.left-1;
        })"""))
        loc('[data-layers-btn]').click()
        layers = lambda: page.evaluate(STATE + '.layerPrefs')
        for preset, key in [('weather','fronts'), ('traffic','traffic'), ('airspace','sectors'), ('airport','adm')]:
            loc('[data-presets]').select_option(preset)
            assert layers()['on'][key]
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        go(page, '4', '.d-mini.on')
        go(page, '5', '[data-undo-preset]')
        loc('[data-undo-preset]').click()
        check('All four presets, original position and saved layer selection after returning',
              layers()['on'] == {'airports': True, 'runways': True} and layers()['saved'][0]['name'] == 'Original'
              and layers()['view']['zoom'] == 4 and not layers().get('beforePreset'))
        loc('.work-tools select').select_option('CYYZ')
        page.wait_for_function(STATE + '.layerPrefs.view.zoom===9')
        check('Airport selector centres the map', abs(layers()['view']['lat'] - 43.68) < .2)
        go(page, '6', '[data-hub-suggestion]')
        expect(modes).to_have_count(0)
        if size[0] <= 1100:
            loc('#mail-to-draft').tap()
            expect(loc('.mail-body')).to_be_in_viewport()
            expect(loc('#mail-to-form')).to_be_focused()
            loc('#mail-to-form').tap()
            expect(loc('#mail-to-draft')).to_be_focused()
            check('One tap to review the email, one tap back to the form', loc('#mail-to-draft').bounding_box()['y'] >= loc('.topbar').bounding_box()['height'])
        expect(loc('#mail-CYUL-aar')).to_have_value('36')
        loc('[data-hub-suggestion] .btn-quiet').click()
        expect(loc('#mail-CYUL-aar')).to_have_value('')
        loc('#mail-CYUL-aar').fill('29')
        page.get_by_role('button', name='Fill empty fields from Vigie').click()
        expect(loc('#mail-CYUL-aar')).to_have_value('29')
        expect(loc('#mail-CYYZ-aar')).to_have_value('48')
        loc('.mail-body').fill('Edited by reviewer')
        loc('.panel-actions [role=radio]').first.click()
        expect(loc('[data-auto-airport]')).to_contain_text('CYYZ')
        loc('.panel-actions [role=radio]').last.click()
        page.reload()
        expect(loc('.mail-body')).to_have_value('Edited by reviewer')
        check('Discard, fill blanks, protect manual fields, keep edited copy through tabs and reload',
              not loc('[data-hub-suggestion]').count())
        for key, name, target in [('7', 'liveatc', 'https://www.liveatc.net/search/?icao='),
                                  ('8', 'flightaware', 'https://www.flightaware.com/live/airport/')]:
            go(page, key, f'[data-{name}-airport]')
            expect(modes).to_have_count(0)
            cards = loc(f'[data-{name}-airport] a')
            check(name + ' destinations, accessible names and safe new tabs for four hubs',
                cards.count() == 4 and all(a.get_attribute('href') == target + airport and
                airport in a.get_attribute('aria-label') and a.get_attribute('target') == '_blank' and
                'noopener' in a.get_attribute('rel') for airport, a in zip(['CYUL','CYYZ','CYYC','CYVR'], cards.all())))
        if size[0] >= 1101:
            loc('[aria-controls=sidebar]').click()
            expect(loc('.icon-rail')).to_be_visible()
            loc('.icon-rail button').first.click()
            check('Collapsed navigation returns to national overview', loc('.view-overview').count() == 1)
        page.close()

    # Drive the actual refresh and alert path with invented replies.
    fx = json.loads(subprocess.check_output(['node', '--import', 'tsx', 'e2e/feed_fixture.ts', 'CYUL,CYYZ']))
    page = workspace(browser, (1440, 900), fx)
    page.wait_for_function(STATE + '.journal.last.CYUL.rate===36 && !!' + STATE + '.lastConfig.CYUL && !!' + STATE + '.notamBaseline.CYUL')
    metar = fx['wx']['stations']['CYUL']['metar']
    metar['cat']['cat'] = 'IFR'
    atis = fx['atis']['stations']['CYUL']['bulletins'][0]
    atis.update(arrRunways=['24R'], depRunways=['24R'], letter='L', broadcastTime=fx['atis']['generatedAt'])
    n = copy.deepcopy(next(n for n in fx['notam']['notams'] if n['category']=='RWY_CLOSURE'))
    n['id'] = 'E1234/26'
    fx['notam']['notams'].append(n)
    for rate in fx['demand']['airports']['CYUL']['data']['rates']:
        rate['aar'] = 4
    page.keyboard.press('r')
    page.wait_for_function(STATE + '.journal.last.CYUL.rate===4 && ' + STATE + '.journal.last.CYUL.wx==="IFR"')
    page.wait_for_function(STATE + '.journal.entries.some(e=>e.kind==="notam-new")')
    events = page.evaluate(STATE + '.journal.entries')
    kinds = set(e['kind'] for e in events if e['icao']=='CYUL')
    check('Replayed refresh records runway, new NOTAM, METAR category, AAR and demand crossing',
          {'config','wx','rate','over','notam-new'} <= kinds)
    page.locator('[data-changes]').click()
    expect(page.locator('.change-log')).to_contain_text('E1234/26')
    check('Live-mode journal offers no fictional history', not page.locator('.change-sample').count())
    page.reload(wait_until='networkidle')
    check('Reloading the same reports does not duplicate events', len(page.evaluate(STATE + '.journal.entries')) == len(events))
    page.close()
    browser.close()
    check('No uncaught browser errors', not errors)
