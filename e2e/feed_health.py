"""Failed sources and demonstration data (1.55): a feed that answers while its sources failed is reported as a failed
refresh, what could not be refreshed keeps the last data received, and nothing passes between demonstration and live
data. The /api answers are the demonstration fixtures (invented), served by the test itself.
Usage: python3 e2e/feed_health.py [base_url] [outdir]"""
import copy, json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/shots'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IDS = ['CYUL', 'CYYZ']
FX = json.loads(subprocess.run(['node', '--import', 'tsx', 'e2e/feed_fixture.ts', ','.join(IDS)], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
results = []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)

def wx_down():
    d = copy.deepcopy(FX['wx'])
    for st in d['stations'].values():
        st.update(metar=None, metarSource=None, taf=None, tafSource=None, recent=[], alternates=[], errors=['no METAR/SPECI from any source', 'no TAF from any source'])
    d['sources'] = [{'source': s, 'ok': False, 'error': 'fetch failed'} for s in ('awc-metar', 'awc-taf', 'cfps-wx')]
    return d

def notam_down():
    d = copy.deepcopy(FX['notam'])
    d.update(notams=[], rsc={}, removed={'expired': [], 'cancelled': [], 'replaced': []})
    d['perSite'] = {i: {'source': 'cfps-notam', 'ok': False, 'error': 'fetch failed'} for i in IDS}
    return d

def notam_without_closures():
    d = copy.deepcopy(FX['notam'])
    d['notams'] = [n for n in d['notams'] if n['category'] != 'RWY_CLOSURE']
    return d

def atis_empty():
    return {'generatedAt': FX['atis']['generatedAt'], 'stations': {i: {'bulletins': [], 'errors': {}, 'notes': {}} for i in IDS}, 'sources': []}

class Api:
    """Answers /api/wx, /api/atis and /api/notam; `mode` is 'ok', 'down' (every source failed) or 'ok2' (closures gone)."""
    def __init__(self, page, mode='ok'):
        self.mode = mode
        js = lambda body: dict(status=200, content_type='application/json', body=json.dumps(body))
        page.route(re.compile(r'/api/wx\?'), lambda r: r.fulfill(**js(wx_down() if self.mode == 'down' else FX['wx'])))
        page.route(re.compile(r'/api/atis\?'), lambda r: r.fulfill(**js(atis_empty() if self.mode == 'down' else FX['atis'])))
        page.route(re.compile(r'/api/notam\?'), lambda r: r.fulfill(**js(notam_down() if self.mode == 'down' else notam_without_closures() if self.mode == 'ok2' else FX['notam'])))
        page.route(re.compile(r'/api/demand\?'), lambda r: r.fulfill(**js({'generatedAt': FX['wx']['generatedAt'], 'coverage': None, 'coverageError': 'fetch failed', 'source': 'faa-aadc',
                                                                             'airports': {i: {'ok': False, 'covered': None, 'error': 'fetch failed'} for i in IDS}})))
        page.route(re.compile(r'/api/outlook\?'), lambda r: r.fulfill(**js({'generatedAt': FX['wx']['generatedAt'], 'wx': {}, 'city': {}, 'sources': []})))

def new_page(b, prefs, w=1180, h=900):
    ctx = b.new_context(viewport={'width': w, 'height': h})
    page = ctx.new_page()
    st = {"state": {"prefs": {"lang": "en", "theme": "light", "view": "ops", "timeMode": "utc", "airports": IDS, "rwDensity": "cards", "sidebar": True, "refreshSec": 0, **prefs}}, "version": 2}
    page.add_init_script(f"if (!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
    return ctx, page

def refresh(page):
    page.locator('.refresh button').click(); time.sleep(1.2)

state = lambda page: page.locator('.refresh').get_attribute('data-feed-state')
dot = lambda page: page.locator('.clock i').get_attribute('data-feed-dot')
label = lambda page: page.locator('.refresh-label')
shown = lambda loc: loc.count() > 0 and loc.first.is_visible()
overflow = lambda page: page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    errors = []
    closure = [n for n in FX['notam']['notams'] if n['category'] == 'RWY_CLOSURE' and n.get('queriedFor') == 'CYYZ']
    check('The fixture has a runway closure NOTAM at CYYZ to follow', len(closure) >= 1, [n['id'] for n in closure])

    # ---- 1. a refresh that works, then one where every source fails, then one that works again
    ctx, page = new_page(b, {'demo': False}); page.on('pageerror', lambda e: errors.append(str(e)))
    api = Api(page)
    page.goto(BASE); page.wait_for_selector('#rw-CYYZ'); time.sleep(1.2)
    card = page.locator('#rw-CYYZ')
    c0 = card.inner_text()
    check('Live refresh that works: state ok, green dot, nothing flagged on the card', state(page) == 'ok' and dot(page) == 'ok' and card.locator('[data-rw-nonotam]').count() == 0, (state(page), dot(page)))
    check('…the card shows the closure NOTAM and a crosswind figure', card.locator('.rwc-closure').count() == 1 and 'no wind observation' not in c0, c0[:200].replace('\n', ' / '))
    clos0 = card.locator('.rwc-closure').inner_text()
    api.mode = 'down'; refresh(page)
    bn = page.locator('[data-feed-banner]')
    bt = bn.inner_text().replace('\n', ' ') if bn.count() else ''
    check('Every source fails: the refresh is reported as failed, in words, on a 1180 px screen (iPad)', state(page) == 'failed' and dot(page) == 'failed' and shown(bn)
          and re.search(r'Last refresh failed — showing data received at \d{4}Z\.', bt), (state(page), bt))
    check('…naming what failed', 'weather: none of its sources could be reached · NOTAM: none of its sources could be reached' in bt, bt)
    c1 = card.inner_text()
    nn = card.locator('[data-rw-nonotam]')
    check('…the closure NOTAM received before is still on the card', card.locator('.rwc-closure').count() == 1 and card.locator('.rwc-closure').inner_text() == clos0, clos0)
    check('…with a line saying the NOTAMs were not refreshed and when they were received', nn.count() == 1 and nn.get_attribute('data-rw-nonotam') == 'kept' and re.fullmatch(r'NOTAMs not refreshed: those received at \d{4}Z are shown', nn.inner_text()), nn.inner_text() if nn.count() else '')
    check('…the last weather observation is kept too (the crosswind is still worked out)', 'no wind observation' not in c1 and card.locator('.rwc-xw, .rwc-cxw').count() >= 1)
    strip = page.locator('.att-strip').inner_text() if page.locator('.att-strip').count() else ''
    check('…and the attention strip lists the airports whose NOTAMs are not updated', 'CYYZ NOTAM NOT UPDATED' in strip.replace('\n', ' '), strip.replace('\n', ' ')[:200])
    page.keyboard.press('9'); page.wait_for_selector('#notams')
    ntf = page.locator('[data-nt-failed]')
    check('The NOTAM list says so as well, with the time of the NOTAMs shown', ntf.count() == 1 and re.search(r'CYYZ: fetch failed \(showing the NOTAMs received at \d{4}Z\)', ntf.inner_text()), ntf.inner_text()[:160] if ntf.count() else '')
    page.keyboard.press('1'); page.wait_for_selector('#rw-CYYZ')
    tb = page.evaluate("() => { const r = [...document.querySelectorAll('.topbar > *, .topbar-r > *')].filter(e => e.getClientRects().length).map(e => e.getBoundingClientRect()); let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i], b = r[j]; if (a.width >= window.innerWidth * .6 || b.width >= window.innerWidth * .6) continue; const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); const inside = (a.left <= b.left && a.right >= b.right) || (b.left <= a.left && b.right >= a.right); if (w > 2 && h > 2 && !inside) n++; } return n; }")
    check('No sideways scroll at 1180 px, and nothing overlaps in the top bar', overflow(page) <= 0 and tb == 0, (overflow(page), tb))
    page.screenshot(path=f'{OUT}/feed-failed-1180.png')
    api.mode = 'ok2'; bn.locator('button').click(); time.sleep(1.2)
    check('"Try again" refreshes: the banner goes once a refresh works', page.locator('[data-feed-banner]').count() == 0 and state(page) == 'ok', state(page))
    api.mode = 'down'; refresh(page); api.mode = 'ok2'; refresh(page)
    check('The next refresh works: state ok again, the line is gone, and the closure the source no longer returns is gone',
          state(page) == 'ok' and dot(page) == 'ok' and card.locator('[data-rw-nonotam]').count() == 0 and card.locator('.rwc-closure').count() == 0, (state(page), card.locator('.rwc-closure').count()))
    ctx.close()

    # ---- 2. nothing was ever received
    ctx, page = new_page(b, {'demo': False}); page.on('pageerror', lambda e: errors.append(str(e)))
    api = Api(page, 'down')
    page.goto(BASE); page.wait_for_selector('#rw-CYYZ'); time.sleep(1.2)
    card = page.locator('#rw-CYYZ'); nn = card.locator('[data-rw-nonotam]')
    bt = page.locator('[data-feed-banner]').inner_text().replace('\n', ' ') if page.locator('[data-feed-banner]').count() else ''
    check('Sources down from the start: the banner says no data has been received', state(page) == 'failed' and 'The refresh failed and no data has been received yet.' in bt, bt)
    check('…the card says the NOTAMs were not retrieved and closures are not known', nn.count() == 1 and nn.get_attribute('data-rw-nonotam') == 'none' and nn.inner_text() == 'NOTAMs not retrieved: closures not known', nn.inner_text() if nn.count() else '')
    page.locator('.nav button, .sidebar button, nav button').filter(has_text='Airport weather').first.click(); page.wait_for_selector('[data-rr]'); time.sleep(.5)
    rr = page.locator('[data-rr]')
    check('Weather page: no runway is recommended without an observation', rr.locator('[data-rr-noobs]').count() == 1 and rr.locator('[data-rr-best]').count() == 0, rr.inner_text()[:160].replace('\n', ' / '))
    page.locator('.nav button, .sidebar button, nav button').filter(has_text='Demand & capacity').first.click(); page.wait_for_selector('[data-dc-empty]'); time.sleep(.3)
    de = page.locator('[data-dc-empty]')
    check('Demand page: the arrival lists "could not be retrieved" (not "no airport is covered")', de.get_attribute('data-dc-empty') == 'failed' and 'could not be retrieved from the FAA AADC' in de.inner_text(), de.inner_text())
    page.locator('.nav button, .sidebar button, nav button').filter(has_text='Hub outlook').first.click(); page.wait_for_selector('.ol-card'); time.sleep(.4)
    oc = page.locator('.ol-card').first
    kv = oc.locator('.kvs').inner_text().replace('\n', ' ')
    check('Hub outlook with no forecast: precipitation is "—", never "none expected"', 'none expected' not in kv and re.search(r'Precipitation\s+—', kv), kv)
    check('…and the card is marked "no forecast received"', oc.locator('.conf').inner_text() == 'no forecast received' and 'conf-none' in oc.locator('.conf').get_attribute('class'), oc.locator('.conf').inner_text())
    ctx.close()

    # ---- 3. narrower screens and French
    ctx, page = new_page(b, {'demo': False, 'lang': 'fr'}, w=820, h=1100); page.on('pageerror', lambda e: errors.append(str(e)))
    api = Api(page, 'down')
    page.goto(BASE); page.wait_for_selector('#rw-CYYZ'); time.sleep(1.2)
    bc = page.evaluate("() => getComputedStyle(document.querySelector('.refresh button')).borderTopColor")
    oc_ = page.evaluate("() => getComputedStyle(document.querySelector('.topbar .icon-btn')).borderTopColor")
    bn = page.locator('[data-feed-banner]')
    check('820 px wide: the banner is there too, and the Refresh button and the dot turn amber', state(page) == 'failed' and shown(bn) and not shown(label(page)) and dot(page) == 'failed' and bc != oc_, (bc, oc_))
    check('…in French', 'L’actualisation a échoué et aucune donnée n’a encore été reçue.' in bn.inner_text() and 'météo : aucune de ses sources' in bn.inner_text() and bn.locator('button').inner_text().strip() == 'Réessayer', bn.inner_text().replace('\n', ' '))
    check('…with the reason as the button title (French)', 'actualisation a échoué' in (page.locator('.refresh button').get_attribute('title') or ''), page.locator('.refresh button').get_attribute('title'))
    check('…and no sideways scroll', overflow(page) <= 0, overflow(page))
    nn = page.locator('#rw-CYYZ [data-rw-nonotam]')
    check('French card line', nn.count() == 1 and nn.inner_text() == 'NOTAM non récupérés : fermetures non connues', nn.inner_text() if nn.count() else '')
    ctx.close()
    for w, h in ((390, 844), (1440, 900)):
        ctx, page = new_page(b, {'demo': False, 'lang': 'fr'}, w=w, h=h); page.on('pageerror', lambda e: errors.append(str(e)))
        api = Api(page, 'down')
        page.goto(BASE); page.wait_for_selector('#rw-CYYZ'); time.sleep(1.2)
        bn = page.locator('[data-feed-banner]')
        if w > 1180: check('1440 px wide: the top bar label is written out as well', shown(label(page)) and label(page).inner_text() == 'Échec · aucune donnée' and shown(bn), label(page).inner_text())
        else: check('Phone (390 px): banner shown, no sideways scroll', shown(bn) and overflow(page) <= 0, overflow(page))
        page.screenshot(path=f'{OUT}/feed-failed-{w}.png')
        ctx.close()

    # ---- 4. demonstration data never stays on screen as live data
    ctx, page = new_page(b, {'demo': True}); page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE); page.wait_for_selector('#rw-CYYZ'); time.sleep(1.5)
    persisted = lambda: page.evaluate("() => { const s = JSON.parse(localStorage.getItem('vigie.v1')).state; return { mode: s.trackMode, cfg: Object.keys(s.lastConfig || {}).length, base: Object.keys(s.notamBaseline || {}).length, alerts: (s.alerts || []).length }; }")
    d0 = page.locator('#rw-CYYZ').inner_text(); p0 = persisted()
    check('Demonstration mode: banner shown, cards filled, changes followed as "demo"', page.locator('.demo-banner').count() == 1 and 'ATIS' in d0 and p0['mode'] == 'demo' and p0['cfg'] > 0 and p0['base'] > 0, p0)
    page.route('**/api/**', lambda r: r.abort())   # live requests fail outright, as when offline
    page.locator('button:has-text("Settings")').first.click(); time.sleep(.4)
    page.locator('label.lyr:has-text("synthetic fixtures") input[type=checkbox]').first.uncheck(); time.sleep(2)
    page.keyboard.press('Escape'); time.sleep(.4)
    d1 = page.locator('#rw-CYYZ').inner_text(); p1 = persisted()
    check('Demonstration switched off while the live sources cannot be reached: nothing of the demonstration stays on the card',
          page.locator('.demo-banner').count() == 0 and 'no arrival ATIS' in d1 and 'no wind observation' in d1 and page.locator('#rw-CYYZ .rwc-closure').count() == 0, d1[:160].replace('\n', ' / '))
    check('…the banner says the refresh failed and that there is no data', state(page) == 'failed' and 'no data has been received yet' in page.locator('[data-feed-banner]').inner_text(), page.locator('[data-feed-banner]').inner_text().replace('\n', ' '))
    check('…and what changes were compared against is dropped (no alert between demonstration and live data)', p1 == {'mode': 'live', 'cfg': 0, 'base': 0, 'alerts': 0}, p1)
    ctx.close()

    check('No page errors', not errors, errors[:3])
    b.close()

ok = sum(1 for _, c, _ in results if c)
print(f'\n{ok}/{len(results)} passed')
sys.exit(0 if ok == len(results) else 1)
