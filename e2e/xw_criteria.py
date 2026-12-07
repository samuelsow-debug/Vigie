"""Crosswind criteria beyond the surface limits: low-visibility clause and trace depth (1.55). The thresholds are
invented and answered locally: the manual's values are not in this repository.
Usage: python3 e2e/xw_criteria.py [base_url] [outdir]"""
import json, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/shots'
# invented: low visibility = below 0.5 SM with no RVR of 900 ft or more; TEST airport list: CYYZ has its own criteria
RULES = {'configured': True, 'lowVis': {'visSm': 0.5, 'rvrFt': 900}, 'own': {'CYYZ': {'trace': 13}}}
results = []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)

def new_page(b, rules, lang='en', w=1180, h=1000):
    ctx = b.new_context(viewport={'width': w, 'height': h})
    page = ctx.new_page()
    page.route(re.compile(r'/api/tiers\?what=xw'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(rules)))
    st = {"state": {"prefs": {"demo": True, "lang": lang, "theme": "light", "view": "ops", "timeMode": "utc", "airports": ["CYYZ", "CYYT", "CYUL"]}}, "version": 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
    page.goto(BASE); page.wait_for_selector('#rw-CYYT'); time.sleep(.8)
    return ctx, page

def open_calc(page, icao):
    card = page.locator(f'#rw-{icao}')
    card.locator('.rwc-xw, .rwc-cxw').first.click()
    page.wait_for_selector(f'#rw-{icao} .calc'); time.sleep(.3)
    return card

def pick(card, rwy):
    card.locator('.rwy-chip', has_text=re.compile(f'^{rwy}$')).first.click(); time.sleep(.25)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errors = []
    ctx, page = new_page(b, RULES); page.on('pageerror', lambda e: errors.append(str(e)))
    # demo CYYT: 1/4SM, RVR 1000 ft reported for runway 16 only, fog (no precipitation: dry assumed)
    card = open_calc(page, 'CYYT')
    xt = lambda: card.locator('.ctile').nth(2).inner_text().replace('\n', ' ')
    basis = card.locator('[data-xw-basis]')
    pick(card, '16')
    check('Runway with an RVR at or above the threshold: the dry limit stays (25), no note', 'limit 25 kt · dry' in xt() and basis.count() == 0, xt())
    pick(card, '34')
    check('…the same for its other end', 'limit 25 kt · dry' in xt() and basis.count() == 0, xt())
    pick(card, '10')
    bt = basis.inner_text() if basis.count() else ''
    check('Runway with no RVR reported, visibility below the threshold: a dry runway takes the wet limit (15), and the page says why',
          'limit 15 kt · dry, low visibility' in xt() and basis.get_attribute('data-xw-basis') == 'lowvis' and 'below 0.5 SM' in bt and 'no RVR of 900 ft or more' in bt and 'wet limit, 15 kt' in bt, (xt(), bt))
    page.evaluate("() => { document.querySelector('#rw-CYYT details.disc').open = true; }"); time.sleep(.2)
    check('The limits line and the criteria note carry the clause', 'dry in low visibility 15' in card.locator('.calc-lims').inner_text() and card.locator('[data-xw-lowvis-rule]').count() == 1
          and 'below 0.5 SM and RVR below 900 ft' in card.locator('[data-xw-lowvis-rule]').inner_text() and card.locator('[data-xw-trace-rule]').count() == 0)
    # a 20 kt crosswind: over the 15 kt of low visibility, within the dry 25
    card.locator('.calc .seg button', has_text='Manual').first.click()
    ins = card.locator('.calc-man input')
    hdg = int(re.search(r'10: [\d.]+°T / (\d+)°M', card.locator('details.disc').first.inner_text()).group(1))
    for i, v in enumerate([str((hdg + 90) % 360), '20', '']): ins.nth(i).fill(v)
    time.sleep(.3)
    st = card.locator('.calc-status').inner_text()
    check('20 kt across runway 10: exceeds the 15 kt limit (dry, low visibility)', 'st-over' in (card.locator('.ctile').nth(2).get_attribute('class') or '') and 'exceeds the 15 kt limit (dry, low visibility) by 5 kt' in st, st)
    pick(card, '16')
    xs = card.locator('.ctile').nth(2)
    check('…the same wind on runway 16 (RVR reported) is judged against 25 kt', 'limit 25 kt · dry' in xs.inner_text().replace('\n', ' ') and 'st-over' not in (xs.get_attribute('class') or ''), xs.inner_text().replace('\n', ' '))
    pick(card, '10')
    card.locator('.calc .seg button', has_text='Wet').first.click(); time.sleep(.25)
    check('Surface set to Wet: the wet limit as usual, no low-visibility note', 'limit 15 kt · wet' in xt() and basis.count() == 0, xt())
    card.locator('.calc .seg button', has_text='Auto').first.click(); time.sleep(.2)
    card.locator('.calc').screenshot(path=f'{OUT}/xw-criteria-lowvis.png')

    # an airport with its own criteria: no low-visibility clause, a limit for trace depth
    cz = open_calc(page, 'CYYZ')
    page.evaluate("""() => { document.querySelector('#rw-CYYZ details.disc').open = true; }"""); time.sleep(.2)
    check('Airport with its own criteria: no low-visibility clause shown, trace-depth limit shown',
          cz.locator('[data-xw-lowvis-rule]').count() == 0 and 'TRACE depth only (per the RSC): 13 kt' in cz.locator('[data-xw-trace-rule]').inner_text()
          and '13 trace depth' in cz.locator('.calc-lims').inner_text() and 'low visibility' not in cz.locator('.calc-lims').inner_text(), cz.locator('.calc-lims').inner_text())
    check('The contaminated limit says what it assumes about braking action', 'no pilot braking-action report below fair/medium' in cz.locator('details.disc').inner_text())

    # Settings shows what the criteria add
    cz.locator('.calc-lims button').click(); page.wait_for_selector('#set-limits'); time.sleep(.3)
    sx = page.locator('[data-set-xwrules]').inner_text()
    check('Settings: the clause, the airports it does not apply to, the trace limit', 'below 0.5 SM and RVR below 900 ft takes the wet limit' in sx and 'own criteria (CYYZ)' in sx and 'TRACE depth only: CYYZ 13 kt' in sx, sx)
    ctx.close()

    # the criteria are not served (no manual data on the server): the limits of Settings apply alone, and Settings says so
    ctx, page = new_page(b, {'configured': False}); page.on('pageerror', lambda e: errors.append(str(e)))
    card = open_calc(page, 'CYYT'); pick(card, '10')
    check('Without the manual data: dry limit 25, no clause, as before', 'limit 25 kt · dry' in card.locator('.ctile').nth(2).inner_text().replace('\n', ' ') and card.locator('[data-xw-basis]').count() == 0
          and 'low visibility' not in card.locator('.calc-lims').inner_text())
    card.locator('.calc-lims button').click(); page.wait_for_selector('#set-limits'); time.sleep(.3)
    check('…and Settings says the clause is not available', 'not available on this server' in page.locator('[data-set-xwrules]').inner_text())
    ctx.close()

    # French, phone width
    ctx, page = new_page(b, RULES, lang='fr', w=390, h=844); page.on('pageerror', lambda e: errors.append(str(e)))
    card = open_calc(page, 'CYYT'); pick(card, '10')
    ft = card.locator('[data-xw-basis]').inner_text()
    check('French note', 'Visibilité réduite (moins de 0.5 SM' in ft and 'limite mouillée, 15 kt' in ft and 'sèche, visibilité réduite' in card.locator('.ctile').nth(2).inner_text(), ft)
    check('No horizontal overflow on a phone with the note shown', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 0)
    ctx.close()
    check('No page errors', not errors, '; '.join(errors[:3]))
    b.close()

failed = [r for r in results if not r[1]]
print(f'{len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
