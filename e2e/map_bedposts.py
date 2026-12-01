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
    panel = lambda: page.locator('.bp-panel')
    check('CYYZ (NOC list of ten): IMEBA, LINNG, NUBER placed from FAA data', fixes(page, 'CYYZ') == ['IMEBA', 'LINNG', 'NUBER'], fixes(page, 'CYYZ'))
    check('CYUL (NOC list of six): ALOET, HABBS, OMBRE placed; CARTR not taken from the US fix of that name', fixes(page, 'CYUL') == ['ALOET', 'HABBS', 'OMBRE'], fixes(page, 'CYUL'))
    check('CYYC four, CYVR five (FAA AADC lists)', len(fixes(page, 'CYYC')) == 4 and len(fixes(page, 'CYVR')) == 5, (fixes(page, 'CYYC'), fixes(page, 'CYVR')))
    n_lines = page.evaluate("document.querySelectorAll('.leaflet-overlay-pane path.bp-line').length")
    check('Each placed fix is tied to its airport by a dashed line', n_lines == 15, n_lines)
    heads = {x.get_attribute('data-icao'): x.locator('.bp-lh').inner_text() for x in page.locator('.bp-lists li').all()}
    check('Panel names each list and its source', 'NOC list' in heads.get('CYYZ', '') and '10' in heads.get('CYYZ', '') and 'NOC list' in heads.get('CYUL', '') and 'AADC' in heads.get('CYVR', ''), heads)
    miss = page.locator('.bp-miss').inner_text()
    check('No public position listed (10): BOXUM … VIBLI, CARTR, IMPAC, LFLER', 'No public position (10)' in panel().inner_text() and all(n in miss for n in ['BOXUM', 'DUVOS', 'NAKBO', 'RAGID', 'UDNOX', 'VERKO', 'VIBLI', 'CARTR', 'IMPAC', 'LFLER']), miss)
    page.locator('.bp[data-fix="ALOET"]').dispatch_event('mouseover'); time.sleep(.3)  # off screen: no real hover
    tip = page.locator('.leaflet-tooltip').last.inner_text()
    check('Hover: bedpost, airport, direction it serves, position source', 'ALOET' in tip and 'CYUL bedpost' in tip and 'Northwest arrivals' in tip and 'FAA AIS Designated Points' in tip, tip)
    page.locator('.bp[data-fix="ALOET"]').dispatch_event('mouseout'); page.locator('.bp[data-fix="HABBS"]').dispatch_event('mouseover'); time.sleep(.3)
    tip = page.locator('.leaflet-tooltip').last.inner_text()
    check('HABBS: west arrivals; CARTR keeps its spoken name in the list data', 'West arrivals' in tip, tip)
    # pasting positions from the CFS (test values, not real positions)
    page.locator('.bp-paste').fill('BOXUM 43 55 00N 079 00 00W\nduvos: N44 10 00 W079 50 00\nZZZZZ 43 00 00N 079 00 00W\nRAGID somewhere\nNAKBO 45 00 00N 070 00 00W')
    page.locator('.bp-panel button:has-text("Place on the map")').click(); time.sleep(.5)
    res_txt = page.locator('.bp-result').inner_text()
    check('Pasted lines: two placed; unknown name, unreadable line and a far position refused, each said', 'Placed: BOXUM DUVOS' in res_txt and 'ZZZZZ: not in the bedpost lists' in res_txt and 'RAGID somewhere' in res_txt and 'NAKBO: 4' in res_txt and 'NM from CYYZ' in res_txt, res_txt)
    check('…they appear on the map, marked as entered by you', fixes(page, 'CYYZ') == ['BOXUM', 'DUVOS', 'IMEBA', 'LINNG', 'NUBER'] and page.locator('.bp.user').count() == 2)
    page.locator('.bp[data-fix="BOXUM"] i').hover(); time.sleep(.3)
    tip = page.locator('.leaflet-tooltip').last.inner_text()
    check('Its hover says "entered by you (CFS)"', 'entered by you (CFS)' in tip, tip)
    page.screenshot(path='/tmp/bedposts-yyz.png')
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('Kept after reload (this browser)', page.locator('.bp.user').count() == 2)
    page.locator('.bp-mine li[data-fix="DUVOS"] button').click(); time.sleep(.4)
    check('Remove takes it off the map and back to the missing list', page.locator('.bp[data-fix="DUVOS"]').count() == 0 and 'DUVOS' in page.locator('.bp-miss').inner_text())
    # editing a list
    li = page.locator('.bp-lists li[data-icao="CYVR"]')
    li.locator('button:has-text("Edit")').click(); time.sleep(.2)
    li.locator('input').fill('CAS DY EGRET'); li.locator('button:has-text("Save")').click(); time.sleep(.2)
    check('A list with a name that is not five letters is refused', 'not understood: CAS DY' in li.inner_text(), li.inner_text())
    li.locator('input').fill('casdy, EGRET'); li.locator('button:has-text("Save")').click(); time.sleep(.5)
    check('Edited list saved: CYVR now CASDY and EGRET only, marked "your list"', fixes(page, 'CYVR') == ['CASDY', 'EGRET'] and 'your list' in li.inner_text(), (fixes(page, 'CYVR'), li.inner_text()))
    li.locator('button:has-text("Back to default")').click(); time.sleep(.5)
    check('Back to default restores the five AADC fixes', len(fixes(page, 'CYVR')) == 5)
    page.locator('.lyrrow:has-text("Arrival fixes") input[type=checkbox]').first.uncheck(); time.sleep(.3)
    check('Layer off: no fix drawn, panel gone', page.locator('.bp').count() == 0 and page.locator('.bp-panel').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- live mode: AADC counts on bedposts
    ctx, page = new_page({'demo': False})
    page.route('**/api/demand**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'generatedAt': '2026-12-01T12:04:00Z', 'airports': {'CYYZ': {'ok': True, 'covered': True, 'fetchedAt': '2026-12-01T12:04:00Z', 'data': LIVE_YYZ}}})))
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
    check('Live: CYYZ keeps the NOC list (not the AADC one)', fixes(page, 'CYYZ') == ['IMEBA', 'LINNG', 'NUBER'], fixes(page, 'CYYZ'))
    badge = {x.get_attribute('data-fix'): x.locator('em').inner_text() for x in page.locator('.bp[data-icao="CYYZ"]').all() if x.locator('em').count()}
    check('Live: AADC arrivals in the next hour on the bedposts the AADC counts (12:00–13:00Z quarters)', badge == {'LINNG': '5', 'NUBER': '1'}, badge)
    page.locator('.bp[data-fix="IMEBA"] i').hover(); time.sleep(.3)
    tip = page.locator('.leaflet-tooltip').last.inner_text()
    check('A bedpost the AADC does not count says so instead of showing 0', 'Not one of the AADC fixes' in tip, tip)
    ctx.close()

    # ---------------------------------------------------------------- French, dark aviation base
    ctx, page = new_page({'demo': True}, lang='fr', view={'lat': 49.3, 'lon': -123.3, 'zoom': 8})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    check('French: layer and panel translated', page.locator('.lyrrow:has-text("Repères d’arrivée")').count() == 1 and 'vérifier dans le CFS' in page.locator('.bp-panel').inner_text() and 'liste du NOC' in page.locator('.bp-panel').inner_text())
    page.screenshot(path='/tmp/bedposts-yvr.png')
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))
