"""ILS and CAT II/III (1.44): runway card "ILS" button, CAT II/III runway ends on the card, day-by-day availability
from the NOTAMs, the user's own entries where there is no chart data. Demo NOTAMs (CYUL: CAT II and III 24R not
authorized tomorrow 0200-0900Z, RVR 24R not available; CYYZ: ILS RWY 23 U/S) with INVENTED chart titles routed in
place of /api/tiers?what=procedures. Usage: python3 e2e/ils_cat23.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

SRC = 'Canada Air Pilot (TEST), charts effective 0901Z 29 OCT 2026 to 0901Z 24 DEC 2099, invented for the test'
def ap(iaps): return {'source': SRC, 'var': 0, 'wpts': {}, 'computed': [], 'stars': [], 'iaps': [{'rwy': r, 'crs': 0, 'fixes': [], 'procs': [{'name': n, 'missed': ''} for n in names]} for r, names in iaps]}
PROCS = {'configured': True, 'airports': {
    'CYUL': ap([('06L', ['ILS RWY 06L']), ('06R', ['ILS RWY 06R', 'ILS CAT II RWY 06R']), ('24L', ['ILS RWY 24L', 'RNAV (GNSS) Z RWY 24L']), ('24R', ['ILS RWY 24R', 'ILS CAT II or III RWY 24R'])]),
    'CYYZ': ap([('23', ['ILS RWY 23']), ('05', ['ILS RWY 05', 'ILS CAT II or III RWY 05'])]),
}}
TOMORROW = time.strftime('%Y-%m-%d', time.gmtime(time.time() + 86400))
LATER = time.strftime('%Y-%m-%d', time.gmtime(time.time() + 10 * 86400))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    ctx = b.new_context(viewport={'width': 1440, 'height': 1100})
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('**/api/tiers?what=procedures', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(PROCS)))
    pg.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
    st = {'state': {'prefs': {'demo': True, 'lang': 'en', 'view': 'ops', 'timeMode': 'utc', 'selected': 'CYUL'}}, 'version': 2}
    pg.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    pg.goto(BASE + '/', wait_until='networkidle'); pg.wait_for_timeout(1500)

    btn = pg.locator('[data-ils-toggle="CYUL"]')
    check('Runway card: "ILS" button', btn.count() == 1 and btn.inner_text().strip().startswith('ILS'), btn.inner_text() if btn.count() else '')
    cats = pg.locator('#rw-CYUL [data-ils-cat]').evaluate_all('els => els.map(e => e.textContent.trim())')
    line = ' '.join(pg.locator('#rw-CYUL [data-ils-line]').inner_text().split())
    check('Card line: CAT II/III 24R and CAT II 06R from the charts', sorted(cats) == ['06R', '24R'] and 'CAT II/III 24R' in line and 'CAT II 06R' in line, line)
    yz = pg.locator('[data-ils-toggle="CYYZ"] .adm-badge')
    check('CYYZ: badge counts the ILS out today (ILS RWY 23 U/S)', yz.count() == 1 and yz.inner_text() == '1', yz.inner_text() if yz.count() else 'none')
    check('CYYZ: ILS 23 U/S shown on the card', pg.locator('#rw-CYYZ [data-ils-out]').count() == 1 and 'ILS 23 U/S' in pg.locator('#rw-CYYZ [data-ils-out]').inner_text(), pg.locator('#rw-CYYZ [data-ils-line]').inner_text() if pg.locator('#rw-CYYZ [data-ils-line]').count() else '')
    check('CYUL: no badge today (RVR only, and the CAT II/III outage is tomorrow)', pg.locator('[data-ils-toggle="CYUL"] .adm-badge').count() == 0)

    btn.click(); pg.wait_for_timeout(600)
    panel = pg.locator('[data-ils="CYUL"]')
    rows = panel.locator('[data-ils-rwy]').evaluate_all('els => els.map(e => e.getAttribute("data-ils-rwy"))')
    check('Panel: the four ILS runway ends', sorted(rows) == ['06L', '06R', '24L', '24R'], rows)
    eq = {r: ' '.join(panel.locator(f'[data-ils-rwy="{r}"] td').nth(1).inner_text().split()) for r in rows}
    check('Equipment: CAT II/III, CAT II, ILS (CAT I)', eq.get('24R') == 'CAT II/III' and eq.get('06R') == 'CAT II' and eq.get('06L') == 'ILS (CAT I)', eq)
    r24 = ' '.join(panel.locator('[data-ils-rwy="24R"]').inner_text().split())
    check('Today, 24R: RVR not available — may limit CAT II/III', 'RVR NOT AVBL' in r24 and 'may limit CAT II/III' in r24 and 'E7512/26' in r24, r24)
    check('Today, 06L: no NOTAM', 'no NOTAM' in panel.locator('[data-ils-rwy="06L"]').inner_text())
    days = panel.locator('[data-ils-day]')
    check('Seven day chips, today first', days.count() == 7 and days.first.inner_text().startswith('Today'), days.count())
    tm = panel.locator(f'[data-ils-day="{TOMORROW}"]')
    check('Tomorrow’s chip counts the CAT II/III outage', tm.locator('.ils-n').count() == 1 and tm.locator('.ils-n').inner_text() == '1')
    tm.click(); pg.wait_for_timeout(300)
    r24 = ' '.join(panel.locator('[data-ils-rwy="24R"]').inner_text().split())
    check('Tomorrow, 24R: CAT II/III NOT AUTH 0200Z–0900Z — no CAT II/III', 'CAT II/III NOT AUTH' in r24 and '0200Z–0900Z' in r24 and 'no CAT II/III' in r24, r24)
    check('Red outage marker on 24R (CAT II/III)', panel.locator('[data-ils-rwy="24R"] [data-ils-eff="cat23"]').count() == 1)
    check('Header names the day chosen', time.strftime('%-d', time.gmtime(time.time() + 86400)) in panel.locator('thead').inner_text())
    panel.locator('[data-ils-date]').fill(LATER); pg.wait_for_timeout(300)
    check('Any date: 10 days ahead, nothing out', panel.locator('[data-ils-day].on').count() == 0 and panel.locator('.ils-x').count() == 0, panel.locator('[data-ils-date]').input_value())
    tm.click(); pg.wait_for_timeout(300)
    panel.locator('[data-ils-rwy="24R"] [data-ils-notam="E7511/26"]').click(); pg.wait_for_timeout(500)
    dr = pg.locator('.drawer, [role="dialog"]')
    check('A tap opens the NOTAM', dr.count() > 0 and 'E7511/26' in dr.first.inner_text(), dr.first.inner_text()[:80] if dr.count() else '')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    src = panel.locator('.ils-src').inner_text()
    check('Source line: chart titles and NOTAM-only availability', 'approach chart titles' in src and 'NOTAMs only' in src and 'from the PDF' not in src, src)
    check('No editor where chart data exists', panel.locator('[data-ils-edit]').count() == 0)

    # an airport without chart data: the user enters the categories, kept in this browser
    pg.locator('[data-ils-toggle="CYOW"]').click(); pg.wait_for_timeout(500)
    ow = pg.locator('[data-ils="CYOW"]')
    check('CYOW: no data yet, says so, editor open', 'No ILS equipment data' in ow.inner_text() and ow.locator('[data-ils-edit][open]').count() == 1)
    ends = ow.locator('[data-ils-set]').evaluate_all('els => els.map(e => e.getAttribute("data-ils-set"))')
    first = ends[0] if ends else None
    if first:
        ow.locator(f'[data-ils-set="{first}"]').select_option('cat2'); pg.wait_for_timeout(300)
    check('Entered: the runway end appears as CAT II, "entered by you"', first and 'CAT II' in ow.locator(f'[data-ils-rwy="{first}"]').inner_text() and 'entered by you' in ow.locator('.ils-src').inner_text(), ends)
    check('…and on the card line', first and first in pg.locator('#rw-CYOW [data-ils-line]').inner_text())
    pg.reload(wait_until='networkidle'); pg.wait_for_timeout(1200)
    check('Kept after a reload', first and first in (pg.locator('#rw-CYOW [data-ils-line]').inner_text() if pg.locator('#rw-CYOW [data-ils-line]').count() else ''))

    # French
    pg.evaluate("() => { const s = JSON.parse(localStorage.getItem('vigie.v1')); s.state.prefs.lang = 'fr'; localStorage.setItem('vigie.v1', JSON.stringify(s)); }")
    pg.reload(wait_until='networkidle'); pg.wait_for_timeout(1200)
    pg.locator('[data-ils-toggle="CYYZ"]').click(); pg.wait_for_timeout(500)
    fr = ' '.join(pg.locator('[data-ils="CYYZ"]').inner_text().split())
    check('French: Aujourd’hui, ILS U/S — pas d’approche ILS', 'Aujourd’hui' in fr and 'pas d’approche ILS' in fr and 'Équipement' in fr, fr[:220])
    pg.screenshot(path='/tmp/shots/ils_fr.png', full_page=False)
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
