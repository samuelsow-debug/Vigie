"""Airport weather: Stack layout beside Cards (demo data). Usage: python3 e2e/wx_stack.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
    page = ctx.new_page()
    page.on('pageerror', lambda e: errs.append(str(e)))
    st = {'state': {'prefs': {'lang': 'en', 'view': 'wx', 'demo': True}}, 'version': 2}
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
    check('Cards stay the default (list + detail)', page.locator('.wxcard').count() == 11 and page.locator('.wxd-panel').count() == 1)
    page.get_by_role('radio', name='Stack').click(); time.sleep(.5)
    mode = page.locator('.work-tools [role=radio]')
    check('No display mode on a closed stack', mode.first.is_hidden())
    rows = page.locator('.wxs-row')
    check('Stack: every airport full width, one under the other', rows.count() == 11 and page.locator('.wxcard').count() == 0)
    check('Each row: category, wind, visibility, ceiling, weather, runways, TAF next 6 h', all(page.locator('.wxs-head').inner_text().upper().find(k) >= 0 for k in ['AIRPORT', 'OBSERVED', 'WIND', 'CEILING', 'WEATHER', 'RUNWAYS', 'TAF NEXT 6 H']) and rows.first.locator('.cat').count() >= 1)
    check('METAR / TAF hidden in a collapsed section per airport', page.locator('details.wxs-rawbox').count() == 11 and page.locator('details.wxs-rawbox[open]').count() == 0 and not page.locator('.wxs-raw').first.is_visible())
    page.locator('details.wxs-rawbox summary').first.click(); time.sleep(.3)
    box = page.locator('details.wxs-rawbox').first
    check('Opening it shows the METAR and the TAF lines', box.get_attribute('open') is not None and box.locator('.wxs-raw').first.inner_text().startswith(('METAR', 'SPECI')) and box.locator('.wxs-taf').inner_text().startswith('TAF'))
    page.get_by_role('button', name='Show all METAR / TAF').click(); time.sleep(.3)
    check('"Show all" opens every section, "Hide all" closes them', page.locator('details.wxs-rawbox[open]').count() == 11)
    page.get_by_role('button', name='Hide all').click(); time.sleep(.3)
    check('…and Hide all closes them', page.locator('details.wxs-rawbox[open]').count() == 0)
    crit = page.evaluate("getComputedStyle(document.body).getPropertyValue('--crit').trim()")
    red = page.evaluate("(() => { const el = [...document.querySelectorAll('.wxs-wx')].find(e => e.textContent.trim() && e.textContent.trim() !== '—'); if (!el) return null; const d = document.createElement('span'); d.style.color = getComputedStyle(document.body).getPropertyValue('--crit'); document.body.appendChild(d); const want = getComputedStyle(d).color; d.remove(); return [getComputedStyle(el).color, want]; })()")
    check('Weather shown in red', red and red[0] == red[1], red)
    page.get_by_role('radio', name='Worst first').click(); time.sleep(.3)
    first_cat = rows.first.locator('.cat').first.inner_text().strip()
    check('Worst first puts the lowest category on top', first_cat.startswith('LIFR'), first_cat)
    rows.nth(1).locator('.wxs-main').click(); time.sleep(.5)
    mode.first.click()
    check('Essential collapses the open airport’s analysis', page.locator('.v2-rec[open]').count() == 0)
    mode.last.click()
    check('Advanced opens the airport’s analysis', page.locator('.v2-rec[open]').count() == 1)
    check('Clicking a row opens its full detail in place', rows.nth(1).locator('.wxs-detail').count() == 1 and page.locator('.wxs-detail').count() == 1 and rows.nth(1).locator('.wxs-main').get_attribute('aria-expanded') == 'true')
    rows.nth(1).locator('.wxs-main').click(); time.sleep(.3)
    check('Clicking again closes the detail and hides the mode', page.locator('.wxs-detail').count() == 0 and mode.first.is_hidden())
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Layout and order kept after reload', page.locator('.wxs-row').count() == 11 and page.get_by_role('radio', name='Worst first').get_attribute('aria-checked') == 'true')
    check('No horizontal overflow (desktop)', not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'))
    page.set_viewport_size({'width': 390, 'height': 844}); time.sleep(.5)
    check('Phone: rows wrap, labels shown, no overflow', not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1') and page.locator('.wxs-head').is_hidden())
    page.set_viewport_size({'width': 1440, 'height': 1000}); time.sleep(.3)
    page.get_by_role('radio', name='Cards').click(); time.sleep(.4)
    check('Back to Cards', page.locator('.wxcard').count() == 11 and page.locator('.wxs-row').count() == 0)
    redc = page.evaluate("(() => { const el = document.querySelector('.wxc-wx'); return el ? getComputedStyle(el).color : null; })()")
    check('Weather in red on the cards too', redc is not None and redc == red[1], (redc, red[1] if red else None))
    page.locator('.topbar').get_by_text('FR', exact=True).first.click(); time.sleep(.3)
    check('French labels (Cartes / Pile)', page.get_by_role('radio', name='Pile').count() == 1 and page.get_by_role('radio', name='Cartes').count() == 1)
    ctx.close()
    check('No page errors', not errs, errs)
    b.close()
print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
