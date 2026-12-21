"""Visual + interaction checks in demo mode (fixtures). Usage: python3 e2e/screens.py [base_url] [outdir]"""
import json, os, sys, time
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

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    errors = []
    for name, vp, prefs in [('desktop-ops', (1440, 900), {}), ('desktop-ops-light', (1440, 900), {'theme': 'light'}),
                            ('desktop-wx', (1440, 900), {'view': 'wx', 'selected': 'CYYC'}), ('desktop-outlook', (1440, 900), {'view': 'outlook'}),
                            ('desktop-map', (1440, 900), {'view': 'map'}), ('ipad-ops', (1024, 1366), {}), ('ipad-landscape-wx', (1366, 1024), {'view': 'wx', 'selected': 'CYYZ'}),
                            ('phone-ops', (390, 844), {}), ('phone-wx', (390, 844), {'view': 'wx'}), ('desktop-ops-fr', (1440, 900), {'lang': 'fr', 'timeMode': 'local'}),
                            ('desktop-wx-light', (1440, 900), {'view': 'wx', 'selected': 'CYYT', 'theme': 'light'}),
                            ('desktop-demand', (1440, 900), {'view': 'demand', 'demandSel': 'CYYZ'}), ('ipad-demand', (1024, 1366), {'view': 'demand', 'demandSel': 'CYYZ'}),
                            ('phone-demand', (390, 844), {'view': 'demand'}), ('desktop-demand-light', (1440, 900), {'view': 'demand', 'theme': 'light'}),
                            ('desktop-compact', (1440, 900), {'rwDensity': 'compact'})]:
        ctx = b.new_context(viewport={'width': vp[0], 'height': vp[1]}, device_scale_factor=1, has_touch=vp[0] < 1100)
        page = ctx.new_page()
        page.on('pageerror', lambda e, n=name: errors.append(f'{n}: {e}'))
        page.on('console', lambda m, n=name: errors.append(f'{n} console.{m.type}: {m.text}') if m.type == 'error' and 'ERR_TUNNEL_CONNECTION_FAILED' not in m.text else None)  # map tiles are unreachable from the test sandbox
        setup(page, **prefs)
        page.goto(BASE + '/', wait_until='networkidle')
        time.sleep(1.2)
        page.screenshot(path=f'{OUT}/{name}.png', full_page=False)
        if name == 'desktop-ops':
            page.keyboard.press('9'); page.wait_for_selector('#notams'); time.sleep(.6)
            page.screenshot(path=f'{OUT}/desktop-notams.png')
        if name == 'desktop-wx':
            page.locator('.wxd-panel').screenshot(path=f'{OUT}/desktop-wx-metar.png')
            page.locator('.pill-tabs button:has-text("TAF forecast")').click(); time.sleep(.4)
            page.locator('.wxd-panel').screenshot(path=f'{OUT}/desktop-wx-taf.png')
            page.locator('.el-card.k-TEMPO').first.click(); time.sleep(.3)
            page.locator('.conditions').screenshot(path=f'{OUT}/desktop-wx-tempo.png')
            page.locator('.pill-tabs button:has-text("Latest METAR")').click()
        if name == 'ipad-ops':
            page.locator('#rw-CYUL .rwc-xw').click(); time.sleep(.4)
            page.screenshot(path=f'{OUT}/ipad-crosswind.png')
        if name == 'phone-ops':
            page.locator('.topbar .icon-btn.ghost').click(); time.sleep(.4)
            page.screenshot(path=f'{OUT}/phone-menu.png')
            page.locator('.scrim').click(position={'x': 370, 'y': 400}); time.sleep(.3)
        overflow = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
        check(f'{name}: no horizontal page overflow', overflow <= 1, f'overflow={overflow}px')
        ctx.close()
    check('no page errors', not errors, '; '.join(errors[:6]))
    b.close()
print(json.dumps({'pass': sum(r[1] for r in results), 'fail': sum(not r[1] for r in results)}))
sys.exit(0 if all(r[1] for r in results) else 1)
