"""GDP model, FSM-like features (1.37): paste an advisory, model as of the ADL time, UDP settings, FSM comparison,
15-minute delay table. Demo AADC data (CYUL); the advisories are invented, in the NAV CANADA / ATCSCC layout, timed
from the current hour so they fall on the demo traffic. Usage: python3 e2e/gdp_precise.py [base_url]"""
import json, re, sys, time
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TIERS = {'configured': True, 'tiers': {'CYUL': [['Tier 1', 'CZY CZU ZNY'], ['Tier 2', 'CZY CZU ZNY ZBW ZOB CZM']]}}
now = datetime.now(timezone.utc)
h = now.replace(minute=0, second=0, microsecond=0)
start = h + timedelta(hours=2, minutes=15)
end_incl = h + timedelta(hours=4, minutes=44)
adl = now - timedelta(minutes=20)
d = lambda t: f"{t.day:02d}/{t.hour:02d}{t.minute:02d}Z"
ADV = f"""ATCSCC Advisory
NAV CANADA ADVZY 099 CYUL/CZU {now.month:02d}/{now.day:02d}/{now.year} CDM PROPOSED GROUND DELAY PROGRAM
MESSAGE: CTL ELEMENT: CYUL
ELEMENT TYPE: APT
ADL TIME: {adl.hour:02d}{adl.minute:02d}Z
DELAY ASSIGNMENT MODE: UDP
ARRIVALS ESTIMATED FOR: {d(start)} – {d(end_incl)}
ANTICIPATED PROGRAM RATE: 20/18/20
FLT INCL: ALL CNDN AND CONTIGUOUS US DEP
DEP SCOPE: (2NDTIER) CZY CZU ZNY ZBW ZOB CZM
DELAY LIMIT: 150
ANTICIPATED MAXIMUM DELAY: 64
ANTICIPATED AVERAGE DELAY: 22
IMPACTING CONDITION: WEATHER / LOW CEILINGS"""

def kpi(page, label):
    return page.locator('.gdp-res .d-kpi', has=page.locator(f'text={label}')).locator('b').inner_text().strip()
def num(s):
    m = re.search(r'-?\d+', s or ''); return int(m.group()) if m else None

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(lang='en'):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1100})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(TIERS)))
        st = {'state': {'prefs': {'lang': lang, 'view': 'demand', 'demo': True, 'demandSel': 'CYUL', 'timeMode': 'utc'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
        page.get_by_role('tab', name='GDP model' if lang == 'en' else 'Modèle de GDP').click(); time.sleep(.6)
        return ctx, page

    ctx, page = new_page()
    check('"Paste advisory" button above the inputs', page.locator('[data-adv-open]').count() == 1)
    page.locator('[data-adv-open]').click(); time.sleep(.2)
    ta = page.locator('[data-adv-panel] textarea')
    ta.fill('ATCSCC ADVZY 001 DCC OPERATIONS PLAN\nnothing'); page.locator('[data-adv-apply]').click(); time.sleep(.2)
    check('Text that is not a GDP advisory is refused, with the reason', 'Not read as a GDP advisory' in page.locator('[data-adv-panel]').inner_text())
    ta.fill(ADV.replace('CTL ELEMENT: CYUL', 'CTL ELEMENT: CYVR')); page.locator('[data-adv-apply]').click(); time.sleep(.2)
    check('An advisory for another airport is refused', 'is for CYVR' in page.locator('[data-adv-panel]').inner_text())
    ta.fill(ADV); page.locator('[data-adv-apply]').click(); time.sleep(.8)
    check('Applying closes the panel and names the advisory', page.locator('[data-adv-panel]').count() == 0 and 'advisory 099 (proposed, ADL' in page.locator('[data-adv-ref]').inner_text(), page.locator('[data-adv-ref]').inner_text() if page.locator('[data-adv-ref]').count() else '')
    times = page.locator('.gdp-form input[inputmode=numeric]').all_input_values() if False else [x.input_value() for x in page.locator('.gdp-form .tf input').all()]
    check('Window filled from the advisory (end minute included → until the next minute)', f"{start.hour:02d}{start.minute:02d}" in times and f"{end_incl.hour:02d}{(end_incl.minute + 1) % 60:02d}" in times, times)
    aar = [x.input_value() for x in page.locator('[data-ge-aar] input').all()]
    check('Hourly rates filled (20/18/20)', aar[:3] == ['20', '18', '20'], aar)
    check('Tier matched by its number and its facilities', page.locator('.gdp-form select').nth(2).input_value() == 'Tier 2')
    check('Modelled as of the ADL time', page.locator('[data-asof]').input_value() == 'adl' and page.locator('[data-gdp-asof]').count() == 1, page.locator('[data-gdp-asof]').inner_text() if page.locator('[data-gdp-asof]').count() else '')
    vs = page.locator('[data-gdp-vs]')
    vtxt = vs.inner_text() if vs.count() else ''
    check('FSM vs Vigie table: average and maximum with the difference', vs.count() == 1 and 'FSM advisory 099 (proposed' in vtxt and 'UDP' in vtxt and '22' in vtxt and '64' in vtxt and 'Δ' in vtxt, vtxt)
    avg = num(kpi(page, 'Average delay'))
    check('The Vigie average in the table is the model\'s', str(avg) in vtxt, (avg, vtxt))
    check('Vigie\'s maximum names its flight; the note says which figures to compare', re.search(r'\d+ [A-Z]{3}\d+', vtxt) is not None and 'the maximum is a single flight' in vtxt, vtxt[-260:])
    fin = page.locator('[data-vs-in="fsmTotal"]'); fin.fill('5000'); time.sleep(.3)
    tot = page.locator('[data-gdp-vs] tr', has_text='Total delay (min)').inner_text()
    check('FSM power-run figures can be typed for the comparison (total delay, with the difference)', re.search(r'[+-]\d+|\b0\b', tot.split('\t')[-1]) is not None and page.locator('[data-vs-in]').count() == 3, tot)
    cal = page.locator('[data-gdp-cal-btn]')
    check('A button offers to match FSM\'s average for this airport', cal.count() == 1 and 'Match FSM’s average: set Medium for CYUL' in cal.inner_text(), cal.inner_text() if cal.count() else '')
    cal.click(); time.sleep(1.2)
    msg = page.locator('[data-gdp-cal-msg]').inner_text() if page.locator('[data-gdp-cal-msg]').count() else ''
    mpct = re.search(r'Medium for CYUL set to (\d+) %', msg)
    avg_c = num(kpi(page, 'Average delay'))
    pu_sel = page.locator('.gdp-form select').nth(3)
    check('Calibrated: Medium for CYUL set to the share whose average is closest to FSM\'s (22), and used', mpct is not None and pu_sel.input_value() == 'medium' and f'Medium ({mpct.group(1)} %)' in pu_sel.inner_text() and abs(avg_c - 22) <= abs(avg - 22), (msg, avg, avg_c))
    pf = json.loads(page.evaluate("localStorage.getItem('vigie.v1')"))['state']['prefs']
    check('Kept for this airport only (general levels unchanged)', pf.get('popupPctBy', {}).get('CYUL', {}).get('medium') == int(mpct.group(1)) and pf['popupPct'] == {'low': 5, 'medium': 10, 'high': 20}, (pf.get('popupPctBy'), pf['popupPct']))
    order = page.locator('[data-gdp-order]').inner_text()
    check('Order basis stated (demo: no ETA log → current ETAs, with how to get schedule order)', 'current ETAs' in order and 'Keep Vigie open' in order, order)
    page.locator('.disc summary', has_text='Pop-ups and UDP settings').click(); time.sleep(.2)
    check('UDP settings: target delay multiplier, and the delay limit from the advisory (150)', page.locator('[data-udp-mult]').input_value() == '1' and page.locator('[data-udp-limit]').input_value() == '150')
    page.locator('.gdp-form select').nth(3).select_option('high'); time.sleep(.5)
    pts = page.locator('.gdp-res .d-points').inner_text()
    check('With reserved pop-ups, what a pop-up would get is stated per hour', 'A pop-up would get about' in pts, pts[:400])
    a_hi = num(kpi(page, 'Average delay'))
    page.locator('[data-udp-mult]').fill('3'); time.sleep(.5)
    pts3 = page.locator('.gdp-res .d-points').inner_text()
    check('A larger target delay multiplier moves the reserved slots later (pop-up delays grow)', pts3 != pts, (pts[:200], pts3[:200]))
    page.locator('.disc summary', has_text='Average delay per 15 minutes').click(); time.sleep(.2)
    rows = page.locator('[data-gdp-bins] tbody tr').count()
    check('15-minute delay table covers the program (10 periods of 15 min)', rows == 10, rows)
    page.locator('[data-asof]').select_option('now'); time.sleep(.5)
    check('"Now" drops the as-of note', page.locator('[data-gdp-asof]').count() == 0)
    page.get_by_role('tab', name='GDP evaluation').click(); time.sleep(.8)
    ga = page.locator('[data-ge-adv]').inner_text() if page.locator('[data-ge-adv]').count() else ''
    check('GDP evaluation recalls what FSM anticipated (advisory 099: average 22, maximum 64) next to what is measured', 'advisory 099' in ga and 'average 22 min, maximum 64 min' in ga and 'Measured in this period' in ga, ga)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.5)
    page.locator('[data-adv-ref] button').click(); time.sleep(.3)
    check('"Forget" removes the advisory comparison', page.locator('[data-gdp-vs]').count() == 0)
    page.reload(wait_until='networkidle'); time.sleep(1)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.5)
    check('The model set-up is kept after a reload', [x.input_value() for x in page.locator('[data-ge-aar] input').all()][:3] == ['20', '18', '20'])
    ctx.close()

    # French
    ctx, page = new_page('fr')
    page.locator('[data-adv-open]').click(); time.sleep(.2)
    page.locator('[data-adv-panel] textarea').fill(ADV); page.locator('[data-adv-apply]').click(); time.sleep(.8)
    txt = page.locator('.gdp').inner_text()
    check('French: advisory, as-of and comparison in French', 'Coller un avis' in txt and 'Configuré à partir de l’avis 099 (proposé' in txt and 'Modéliser au' in txt and 'vs ce modèle' in txt, txt[:300])
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

failed = [n for n, ok in res if not ok]
print(f'\n{len(res) - len(failed)}/{len(res)} passed')
sys.exit(1 if failed else 0)
