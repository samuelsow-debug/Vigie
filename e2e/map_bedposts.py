"""Map: arrival fixes ("bedposts") layer. Demo mode (AADC list read on 2026-12-01, FAA positions) and live mode with
/api/demand answered locally (AADC-shaped data). Usage: python3 e2e/map_bedposts.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def bucket(start, fix):
    n = sum(fix.values())
    return {'start': start, 'status': {'arrived': 0, 'active': n, 'departing': 0, 'pastDept': 0, 'edct': 0, 'irregular': 0}, 'raw': {'Flight Active': n}, 'total': n, 'fix': fix, 'center': {}, 'flights': []}
LIVE_YYZ = {'icao': 'CYYZ', 'updated': '2026-12-01T12:00:00.000Z', 'control': 'No GDP', 'defaultAar': 48, 'rates': [], 'totalFlights': 9, 'cancelled': 0,
            'fixes': ['LINNG', 'NUBER', 'AP', 'OTHER'],
            'buckets': [bucket('2026-12-01T11:45:00Z', {'LINNG': 7}), bucket('2026-12-01T12:00:00Z', {'LINNG': 2, 'NUBER': 1}), bucket('2026-12-01T12:15:00Z', {'LINNG': 3}), bucket('2026-12-01T13:15:00Z', {'NUBER': 4})]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def new_page(prefs, lang='en', view=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time('2026-12-01T12:05:00Z')
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        lp = {'base': 'auto', 'on': {'bedposts': True, 'airports': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': view or {'lat': 43.7, 'lon': -79.5, 'zoom': 8}}
        st = {'state': {'prefs': {'lang': lang, 'view': 'map', 'timeMode': 'utc', **prefs}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        return ctx, page

    fixes = lambda page, icao=None: sorted(x.get_attribute('data-fix') for x in page.locator(f'.bp[data-icao="{icao}"]' if icao else '.bp').all())

    # ---------------------------------------------------------------- demo mode
    ctx, page = new_page({'demo': True})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    check('CYYZ: LINNG, NUBER, IMEBA placed from FAA data', fixes(page, 'CYYZ') == ['IMEBA', 'LINNG', 'NUBER'], fixes(page, 'CYYZ'))
    check('CYUL: HABBS, LATTS, VIDGO placed; CYYC four; CYVR five', fixes(page, 'CYUL') == ['HABBS', 'LATTS', 'VIDGO'] and len(fixes(page, 'CYYC')) == 4 and len(fixes(page, 'CYVR')) == 5, (fixes(page, 'CYUL'), fixes(page, 'CYYC'), fixes(page, 'CYVR')))
    n_lines = page.evaluate("document.querySelectorAll('.leaflet-overlay-pane path.bp-line').length")
    check('Each placed fix is tied to its airport by a dashed line', n_lines == 15, n_lines)
    missing = sorted(x.get_attribute('data-fix') for x in page.locator('.bp-entry').all())
    check('No public position: IKLUK, BOXUM, RAGID listed for entry, not placed', missing == ['BOXUM', 'IKLUK', 'RAGID'] and not page.locator('.bp[data-fix="BOXUM"]').count(), missing)
    check('Panel says positions are FAA data to check against the CFS, list read on 1 Dec 2026', 'check them against the CFS' in page.locator('.bp-panel').inner_text() and '1 Dec 2026' in page.locator('.bp-panel').inner_text())
    # tooltip
    page.locator('.bp[data-fix="LINNG"] i').hover(); time.sleep(.3)
    tip = page.locator('.leaflet-tooltip').last.inner_text() if page.locator('.leaflet-tooltip').count() else ''
    check('Hover: fix, airport, source of the position', 'LINNG' in tip and 'CYYZ arrival fix' in tip and 'FAA AIS Designated Points' in tip, tip)
    # user entry
    form = page.locator('.bp-entry[data-fix="BOXUM"]')
    form.locator('input').fill('BOXUM somewhere'); form.locator('button').click(); time.sleep(.2)
    check('A position that cannot be read is refused, formats shown', 'Position not understood' in form.inner_text() and 'ddmmssN' in form.inner_text())
    form.locator('input').fill('45 00 00N 070 00 00W'); form.locator('button').click(); time.sleep(.2)
    check('A position far from the airport is refused (distance given)', 'NM from CYYZ' in form.inner_text(), form.inner_text())
    form.locator('input').fill('43 55 00N 079 00 00W'); form.locator('button').click(); time.sleep(.5)
    check('Typed position placed, marked as entered by you', page.locator('.bp.user[data-fix="BOXUM"]').count() == 1 and page.locator('.bp-mine li[data-fix="BOXUM"]').count() == 1)
    page.locator('.bp[data-fix="BOXUM"] i').hover(); time.sleep(.3)
    tip = page.locator('.leaflet-tooltip').last.inner_text()
    check('Its hover says "entered by you (CFS)"', 'entered by you (CFS)' in tip, tip)
    page.screenshot(path='/tmp/bedposts-yyz.png')
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('Kept after reload (this browser)', page.locator('.bp.user[data-fix="BOXUM"]').count() == 1)
    page.locator('.bp-mine li[data-fix="BOXUM"] button').click(); time.sleep(.4)
    check('Remove takes it off the map and back to the list', page.locator('.bp[data-fix="BOXUM"]').count() == 0 and page.locator('.bp-entry[data-fix="BOXUM"]').count() == 1)
    page.locator('.lyrrow:has-text("Arrival fixes") input[type=checkbox]').first.uncheck(); time.sleep(.3)
    check('Layer off: no fix drawn, panel gone', page.locator('.bp').count() == 0 and page.locator('.bp-panel').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- live mode: AADC list and counts
    ctx, page = new_page({'demo': False})
    page.route('**/api/demand**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'generatedAt': '2026-12-01T12:04:00Z', 'airports': {'CYYZ': {'ok': True, 'covered': True, 'fetchedAt': '2026-12-01T12:04:00Z', 'data': LIVE_YYZ}}})))
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
    check('Live: the AADC list decides the fixes (LINNG, NUBER; "AP" and "OTHER" are not fixes)', fixes(page, 'CYYZ') == ['LINNG', 'NUBER'], fixes(page, 'CYYZ'))
    badge = {x.get_attribute('data-fix'): x.locator('em').inner_text() for x in page.locator('.bp[data-icao="CYYZ"]').all() if x.locator('em').count()}
    check('Live: AADC arrivals over each fix in the next hour (12:00–13:00Z quarters)', badge == {'LINNG': '5', 'NUBER': '1'}, badge)
    check('Other airports without live data keep the 1 Dec list', fixes(page, 'CYUL') == ['HABBS', 'LATTS', 'VIDGO'])
    ctx.close()

    # ---------------------------------------------------------------- French, dark aviation base
    ctx, page = new_page({'demo': True}, lang='fr', view={'lat': 49.3, 'lon': -123.3, 'zoom': 8})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    check('French: layer and panel translated', page.locator('.lyrrow:has-text("Repères d’arrivée")').count() == 1 and 'vérifier dans le CFS' in page.locator('.bp-panel').inner_text())
    page.screenshot(path='/tmp/bedposts-yvr.png')
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))
