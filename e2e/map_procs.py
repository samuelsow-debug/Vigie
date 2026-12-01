"""Map: runways with extended centrelines, and STARs/approaches. The procedure feed is answered locally with
INVENTED test points (the real chart data is never in this repository). Demo mode: CYUL lands 06L/06R in the demo ATIS.
Usage: python3 e2e/map_procs.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TEST = {'CYUL': {
    'source': 'TEST DATA — invented points', 'var': -15,
    'wpts': {'TESTA': [45.20, -74.30], 'TESTB': [45.30, -74.05], 'TESTC': [45.36, -73.92], 'TESTD': [45.62, -73.55], 'TESTE': [45.70, -73.30], 'TESTF': [45.33, -73.89]},
    'computed': ['TESTF'],
    'stars': [{'id': 'TST1', 'name': 'TEST ONE', 'code': 'TESTA.TEST1', 'chart': 'T-1',
               'trans': [{'name': 'TESTA', 'pts': ['TESTA', 'TESTB']}],
               'routes': [{'rwys': ['06L', '06R'], 'pts': ['TESTB', 'TESTC'], 'trk': 237}, {'rwys': ['24L', '24R'], 'pts': ['TESTB', 'TESTD'], 'trk': 57}],
               'restr': {'TESTA': 'BFL250'}, 'restrRwy': {'06': {'TESTB': 'B9000 S220'}, '24': {'TESTB': 'B16000'}}},
              {'id': 'TST2', 'name': 'TEST TWO', 'code': 'TESTE.TEST2', 'chart': 'T-2', 'trans': [],
               'routes': [{'rwys': ['24L', '24R'], 'pts': ['TESTE', 'TESTD']}], 'restr': {}}],
    'iaps': [{'rwy': '06L', 'crs': 57, 'fixes': [{'n': 'TESTF', 'role': 'FAF', 'alt': 'GP1520 A1500'}], 'procs': [{'name': 'ILS RWY 06L (test)', 'missed': 'Climb to 700 (test).'}, {'name': 'RNAV (GNSS) Z RWY 06L (test)', 'missed': 'Climb to 700 (test).'}]},
             {'rwy': '24R', 'crs': 237, 'fixes': [{'n': 'TESTD', 'role': 'IF', 'alt': '3000'}], 'procs': [{'name': 'ILS RWY 24R (test)', 'missed': 'Climb (test).'}]}],
}}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def new_page(on, lang='en', proc=None, answer=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time('2026-12-01T17:00:00Z')
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        page.route('**/api/tiers?what=procedures', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(answer if answer is not None else {'configured': True, 'airports': TEST})))
        lp = {'base': 'aviation', 'on': on, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 45.42, 'lon': -73.9, 'zoom': 10}, **({'proc': proc} if proc else {})}
        st = {'state': {'prefs': {'demo': True, 'lang': lang, 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
        return ctx, page

    def tip(page, sel):
        page.locator(sel).first.dispatch_event('mouseover'); time.sleep(.3)
        t = page.locator('.leaflet-tooltip').last.inner_text() if page.locator('.leaflet-tooltip').count() else ''
        page.locator(sel).first.dispatch_event('mouseout'); return t

    names = lambda page: sorted(x.get_attribute('data-pw') for x in page.locator('.pw').all())

    # ---------------------------------------------------------------- runways
    ctx, page = new_page({'runways': True})
    ids = sorted(x.get_attribute('data-rw') for x in page.locator('.rw-id[data-rw^="CYUL-"]').all())
    check('CYUL: four runway ends labelled', ids == ['CYUL-06L', 'CYUL-06R', 'CYUL-24L', 'CYUL-24R'], ids)
    arr = sorted(x.get_attribute('data-rw') for x in page.locator('.rw-id.arr[data-rw^="CYUL-"]').all())
    check('Arrival runways in use (demo ATIS 06L/06R) highlighted', arr == ['CYUL-06L', 'CYUL-06R'], arr)
    n_used = page.evaluate("document.querySelectorAll('path.rw-body.used').length")
    check('Runways in use drawn bolder', n_used >= 2, n_used)
    page.locator('path.rw-cl.arr').first.dispatch_event('mouseover'); time.sleep(.3)
    t = page.locator('.leaflet-tooltip').last.inner_text()
    check('In-use centreline: 15 NM, ticks each NM, says ATIS and the (non-official) source', '15 NM' in t and 'Arrival runway in use' in t and 'OurAirports' in t, t)
    check('Runway layer note in the panel', 'not an official source' in page.locator('.lyrrow:has-text("Runways and extended") ~ .bp-panel, .bp-panel').first.inner_text())
    page.screenshot(path='/tmp/runways.png')
    ctx.close()

    # ---------------------------------------------------------------- procedures, runways in use
    ctx, page = new_page({'procs': True, 'runways': True})
    check('In use (06): transition + 06 route + 06L approach points; nothing of the 24 side', names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTF'], names(page))
    n_open = page.evaluate("document.querySelectorAll('path.pr-star.open').length")
    check('The 06 route ends on its charted track (open end)', n_open == 1, n_open)
    t = tip(page, '.pw[data-pw="TESTB"]')
    check('Point hover: STAR and runway-direction restriction in words', 'TEST ONE (06L, 06R): ≤ 9,000 · max 220 kt' in t, t)
    t = tip(page, '.pw[data-pw="TESTF"]')
    check('Approach fix hover: role, glidepath / minimum, "placed from the charted distance"', 'FAF 06L' in t and 'glidepath 1,520' in t and '≥ 1,500' in t and 'placed from the charted distance' in t, t)
    page.locator('path.pr-iap').first.dispatch_event('mouseover'); time.sleep(.3)
    t = page.locator('.leaflet-tooltip').last.inner_text()
    check('Approach hover: runway, course, procedures and missed approach', 'CYUL approaches runway 06L' in t and '057°' in t and 'ILS RWY 06L (test)' in t and 'Missed approach' in t, t)
    panel = page.locator('.pr-panel').inner_text()
    check('Panel: airports with procedures, their source, not for navigation', 'Airports with procedures: CYUL' in panel and 'TEST DATA' in panel and 'not for navigation' in panel, panel[:200])
    # all runways
    page.locator('.pr-panel button:has-text("All runways")').click(); time.sleep(.5)
    check('All runways: the 24 route and 24R approach appear', names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTD', 'TESTE', 'TESTF'], names(page))
    page.locator('.pr-panel input[data-group=star]').uncheck(); time.sleep(.4)
    check('STARs off: approach fixes only', names(page) == ['TESTD', 'TESTF'] and page.evaluate("document.querySelectorAll('path.pr-star').length") == 0, names(page))
    page.locator('.pr-panel input[data-group=iap]').uncheck(); time.sleep(.4)
    check('Approaches off too: nothing drawn', page.locator('.pw').count() == 0 and page.evaluate("document.querySelectorAll('path.pr-iap').length") == 0)
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    kept = [page.locator('.pr-panel input[data-group=star]').is_checked(), page.locator('.pr-panel input[data-group=iap]').is_checked()]
    page.locator('.pr-panel input[data-group=star]').check(); page.locator('.pr-panel input[data-group=iap]').check(); time.sleep(.4)
    check('Choices kept after reload (both off, then back on with "All runways" still chosen)', kept == [False, False] and names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTD', 'TESTE', 'TESTF'], (kept, names(page)))
    page.locator('.lyrrow:has-text("STARs and approaches") input[type=checkbox]').first.uncheck(); time.sleep(.3)
    check('Layer off: nothing drawn, panel gone', page.locator('.pw').count() == 0 and page.locator('.pr-panel').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- each STAR and approach selectable
    ctx, page = new_page({'procs': True, 'runways': True})
    item = lambda k: page.locator(f'.pr-panel li[data-proc="{k}"]')
    box = lambda k: item(k).locator('input')
    listed = [x.get_attribute('data-proc') for x in page.locator('.pr-panel li[data-proc]').all()]
    check('Panel lists each STAR and each runway\'s approaches', listed == ['star:CYUL:TST1', 'star:CYUL:TST2', 'iap:CYUL:06L', 'iap:CYUL:24R'], listed)
    t1, t2, a06, a24 = (item(k).inner_text() for k in ['star:CYUL:TST1', 'star:CYUL:TST2', 'iap:CYUL:06L', 'iap:CYUL:24R'])
    check('Rows name the STAR and its chart code, the runway and its approaches', 'TEST ONE' in t1 and 'TESTA.TEST1' in t1 and 'Runway 06L' in a06 and 'ILS · RNAV (GNSS) Z' in a06, (t1, a06))
    check('With runways in use (06): TEST TWO and runway 24R say "not for the runways in use"; TEST ONE and 06L do not',
          'not for the runways in use' in t2 and 'not for the runways in use' in a24 and 'not for the runways' not in t1 and 'not for the runways' not in a06, (t2, a24))
    check('Counts in the group headings', '(2/2)' in page.locator('.pr-gh').first.inner_text() and '(2/2)' in page.locator('.pr-gh').nth(1).inner_text())
    box('star:CYUL:TST1').uncheck(); time.sleep(.4)
    check('TEST ONE unticked: its points and open end gone, the 06L approach stays', names(page) == ['TESTF'] and page.evaluate("document.querySelectorAll('path.pr-star').length") == 0, names(page))
    check('Heading count follows', '(1/2)' in page.locator('.pr-gh').first.inner_text(), page.locator('.pr-gh').first.inner_text())
    box('iap:CYUL:06L').uncheck(); time.sleep(.4)
    check('06L approach unticked: nothing left for runways in use', page.locator('.pw').count() == 0 and page.evaluate("document.querySelectorAll('path.pr-iap').length") == 0)
    page.locator('.pr-panel button:has-text("All runways")').click(); time.sleep(.4)
    check('All runways: only TEST TWO and the 24R approach', names(page) == ['TESTD', 'TESTE'], names(page))
    page.locator('.pr-panel button[data-none=star]').click(); time.sleep(.3)
    box('star:CYUL:TST1').check(); time.sleep(.4)
    check('None, then TEST ONE alone: its transition and both runway routes, plus the 24R approach', names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTD'] and not box('star:CYUL:TST2').is_checked(), names(page))
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    kept = [box(k).is_checked() for k in ['star:CYUL:TST1', 'star:CYUL:TST2', 'iap:CYUL:06L', 'iap:CYUL:24R']]
    check('Ticks kept after reload', kept == [True, False, False, True] and names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTD'], (kept, names(page)))
    page.locator('.pr-panel input[data-group=star]').uncheck(); time.sleep(.3)
    check('STARs group off: its rows greyed and not tickable, the ticks kept', box('star:CYUL:TST1').is_disabled() and box('star:CYUL:TST1').is_checked() and page.locator('.pr-list.dim').count() == 1)
    page.locator('.pr-panel input[data-group=star]').check(); time.sleep(.2)
    page.locator('.pr-panel button[data-all=star]').click(); page.locator('.pr-panel button[data-all=iap]').click(); time.sleep(.4)
    check('All (both groups): everything back', names(page) == ['TESTA', 'TESTB', 'TESTC', 'TESTD', 'TESTE', 'TESTF'] and page.locator('.pr-panel button[data-all=star]').is_disabled(), names(page))
    page.locator('.pr-panel').screenshot(path='/tmp/proc-panel.png')
    ctx.close()
    ctx, page = new_page({'procs': True}, lang='fr')
    t = page.locator('.pr-panel').inner_text()
    check('French: Toutes / Aucune, Piste 06L, "pas pour les pistes en service"', 'Toutes' in t and 'Aucune' in t and 'Piste 06L' in t and 'pas pour les pistes en service' in t, t[-260:])
    ctx.close()

    # ---------------------------------------------------------------- zoom: names hidden when zoomed out
    ctx, page = new_page({'procs': True})
    page.evaluate("document.querySelector('.leaflet-control-zoom-out').click()"); time.sleep(.6)
    page.evaluate("document.querySelector('.leaflet-control-zoom-out').click()"); time.sleep(.6)
    page.evaluate("document.querySelector('.leaflet-control-zoom-out').click()"); time.sleep(.6)
    vis = page.evaluate("getComputedStyle(document.querySelector('.pw b')).display")
    check('Zoomed out (below 8): point names hidden', vis == 'none', vis)
    ctx.close()

    # ---------------------------------------------------------------- not configured, French
    ctx, page = new_page({'procs': True}, lang='fr', answer={'configured': False, 'airports': {}})
    t = page.locator('.pr-panel').inner_text()
    check('Server without the key: says so (French)', 'Aucune donnée de procédures' in t and page.locator('.pw').count() == 0, t[:120])
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))
