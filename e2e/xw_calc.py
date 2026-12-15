"""Crosswind calculator in the runway cards (demo mode). Usage: python3 e2e/xw_calc.py [base_url] [outdir]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/shots'
STATE = {"state": {"prefs": {"demo": True, "lang": "en", "theme": "dark", "view": "ops", "timeMode": "utc"}}, "version": 2}
results = []

def setup(page, **prefs):
    st = json.loads(json.dumps(STATE)); st["state"]["prefs"].update(prefs)
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)

def open_calc(page, icao):
    card = page.locator(f'#rw-{icao}')
    card.locator('.rwc-xw, .rwc-cxw').first.click()
    page.wait_for_selector(f'#rw-{icao} .calc')
    return card

def manual(card, d, s, g=''):
    card.locator('.calc .seg button', has_text='Manual').first.click()
    ins = card.locator('.calc-man input')
    for i, v in enumerate([d, s, g]):
        ins.nth(i).fill(v)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errors = []

    # desktop, dark
    ctx = b.new_context(viewport={'width': 1440, 'height': 1000}, device_scale_factor=1)
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    setup(page); page.goto(BASE); page.wait_for_selector('#rw-CYYZ')
    page.wait_for_selector('#rw-CYYZ .rwc-atis .age')   # the card exists before its data: wait for the ATIS itself
    card = open_calc(page, 'CYYZ')
    chips = card.locator('.rwy-chip')
    check('every runway end is selectable', chips.count() >= 6, f'{chips.count()} chips')
    check('in-use runways are marked', card.locator('.rwy-chip.use').count() >= 2)
    card.locator('.rwy-chip', has_text='06R').first.click()
    check('selecting a runway marks it', 'on' in (card.locator('.rwy-chip', has_text='06R').first.get_attribute('class') or ''))
    check('tiles shown', card.locator('.ctile').count() == 3)
    # demo CYYZ METAR has -RA: automatic condition should be wet
    check('auto surface condition from METAR precipitation', 'Wet' in card.locator('.calc-row').nth(2).inner_text())
    card.locator('.rwc-panel').first.scroll_into_view_if_needed(); time.sleep(.3)
    card.screenshot(path=f'{OUT}/xw-calc-cyyz-obs.png')

    # manual wind 330/25G35 (magnetic) on 06R: strong crosswind from the left → over the wet limit (CYYZ 20)
    manual(card, '330', '25', '35'); time.sleep(.3)
    xt = card.locator('.ctile').nth(2)
    check('crosswind tile red when over the limit', 'st-over' in (xt.get_attribute('class') or ''), xt.inner_text().replace('\n', ' '))
    check('status line explains the exceedance', 'exceeds' in card.locator('.calc-status').inner_text())
    card.screenshot(path=f'{OUT}/xw-calc-cyyz-manual-over.png')

    # surface choice changes the limit: Dry at CYYZ = 30 kt → 35 kt gust still over; 330/18 (no gust) → near/ok
    manual(card, '330', '18', ''); time.sleep(.2)
    card.locator('.calc .seg button', has_text='Dry').first.click(); time.sleep(.2)
    xt = card.locator('.ctile').nth(2)
    check('dry condition uses the airport dry limit (30)', 'limit 30' in xt.inner_text(), xt.inner_text().replace('\n', ' '))
    card.locator('.calc .seg button', has_text='Contaminated').first.click(); time.sleep(.2)
    xt = card.locator('.ctile').nth(2)
    check('contaminated limit 10 → over', 'st-over' in (xt.get_attribute('class') or ''), xt.inner_text().replace('\n', ' '))
    card.locator('.calc .seg button', has_text='Auto').first.click()

    # tailwind case: 06R with wind from 240 at 8 kt → tailwind over 5
    manual(card, '240', '8', ''); time.sleep(.2)
    tt = card.locator('.ctile').nth(1)
    check('tailwind tile red over 5 kt', 'st-over' in (tt.get_attribute('class') or ''), tt.inner_text().replace('\n', ' '))
    card.screenshot(path=f'{OUT}/xw-calc-cyyz-tailwind.png')

    # back to observation; CYYC 33018G29 on 35L/35R
    card.locator('.calc .seg button', has_text='METAR').first.click()
    cy = open_calc(page, 'CYYC'); time.sleep(.3)
    cy.screenshot(path=f'{OUT}/xw-calc-cyyc.png')

    # settings: limits section reachable from the calculator
    cy.locator('.calc-lims button').click(); page.wait_for_selector('#set-limits'); time.sleep(.3)
    check('edit limits opens the settings section', page.locator('#set-limits').is_visible())
    page.locator('#set-limits').screenshot(path=f'{OUT}/xw-settings-limits.png')
    # lower the global dry limit to 10 → CYYC (dry? -SN = wet 15) goes over; attention strip shows XWIND
    page.locator('#set-limits input').nth(1).fill('8'); time.sleep(.3)
    page.keyboard.press('Escape'); time.sleep(.3)
    strip = page.locator('.att-strip').inner_text()
    check('attention strip lists the crosswind exceedance', 'XWIND' in strip, strip.replace('\n', ' ')[:160])
    page.screenshot(path=f'{OUT}/xw-ops-attention.png')
    ctx.close()

    # light theme + French
    ctx = b.new_context(viewport={'width': 1440, 'height': 1000}, device_scale_factor=1)
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    setup(page, theme='light', lang='fr'); page.goto(BASE); page.wait_for_selector('#rw-CYYZ')
    card = open_calc(page, 'CYYZ')
    card.locator('.calc .seg button', has_text='Manuel').first.click()
    ins = card.locator('.calc-man input'); ins.nth(0).fill('330'); ins.nth(1).fill('17'); ins.nth(2).fill(''); time.sleep(.3)
    check('French labels', 'calculateur de vent traversier' in card.inner_text().lower())
    card.screenshot(path=f'{OUT}/xw-calc-fr-light.png')
    ctx.close()

    # phone
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True)
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    setup(page); page.goto(BASE); page.wait_for_selector('#rw-CYYC')
    card = open_calc(page, 'CYYC'); time.sleep(.3)
    card.locator('.calc').scroll_into_view_if_needed()
    overflow = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
    check('no horizontal overflow on phone', overflow <= 0, f'overflow {overflow}')
    card.locator('.calc').screenshot(path=f'{OUT}/xw-calc-phone.png')
    ctx.close()

    # compact density shows the cue too
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    setup(page, rwDensity='compact', windLimits={'dry': 8, 'wet': 8, 'contam': 8, 'tail': 5, 'nearXw': 3, 'nearTw': 1})
    page.goto(BASE); page.wait_for_selector('#rw-CYYC .rwc-cxw b'); time.sleep(.6)
    check('compact card shows a limit pill', page.locator('#rw-CYYC .rwc-cxw .lim-pill').count() >= 1)
    page.locator('.rw-list').screenshot(path=f'{OUT}/xw-compact.png')
    ctx.close()

    check('no page errors', not errors, '; '.join(errors[:3]))
    b.close()

failed = [r for r in results if not r[1]]
print(f'{len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
