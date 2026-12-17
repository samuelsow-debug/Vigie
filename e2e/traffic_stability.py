"""Traffic refresh regression in a real browser, with every API request mocked.

Build first, then run against server/dev-server.ts:
  CHROMIUM_PATH=/path/to/chromium python e2e/traffic_stability.py http://localhost:8787
No ADS-B or paid Flightradar24 requests leave the browser.
"""
import json
import os
import shutil
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright
from layers_helper import layer_box

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
START = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
checks = []
errors = []
paid_requests = []


def check(name, condition, detail=''):
    checks.append((name, bool(condition)))
    print(('PASS' if condition else 'FAIL'), name, detail, flush=True)


def pump_until(page, condition, timeout=5):
    end = time.monotonic() + timeout
    while not condition() and time.monotonic() < end:
        page.clock.run_for(50)  # lets React Suspense and Leaflet animation frames settle
        page.wait_for_timeout(80)
    if not condition():
        print('BROWSER DIAGNOSTIC', page.locator('body').inner_text()[:2200], errors, flush=True)
        raise AssertionError('Timed out waiting for the mocked traffic response')


def count(page):
    return page.locator('.ac i[data-ac]').count()


def advance(page, milliseconds):
    page.clock.fast_forward(milliseconds)
    page.wait_for_timeout(120)


def snapshot(route, page, state):
    q = parse_qs(urlparse(route.request.url).query)
    area = {k: float(q[k][0]) for k in ('lat', 'lon', 'r')}
    now = page.evaluate('Date.now()')
    stamp = datetime.fromtimestamp(now / 1000, timezone.utc).isoformat()
    shift = state['version'] * .025
    ac = [
        {'h': 'abc001', 'c': 'STABLE01', 'r': 'C-TEST', 't': 'B38M',
         'lat': 43.8 + shift, 'lon': -79.4 + shift, 'a': 34000 + state['version'] * 1000,
         'gs': 450, 'trk': 90 + state['version'] * 10, 'vr': 0, 'sq': '2345', 'em': None, 'age': 1, 'src': 'adsb_icao'},
        {'h': 'abc002', 'c': 'STABLE02', 'r': None, 't': 'DH8D',
         'lat': 43.6, 'lon': -79.8, 'a': 7000, 'gs': 210, 'trk': 60,
         'vr': -800, 'sq': '4321', 'em': None, 'age': 2, 'src': 'mlat'},
        {'h': 'abc003', 'c': 'GROUND01', 'r': None, 't': 'DH8D',
         'lat': 43.68, 'lon': -79.62, 'a': 'gnd', 'gs': 5, 'trk': 180,
         'vr': None, 'sq': None, 'em': None, 'age': 2, 'src': 'adsb_icao'},
    ]
    result = {'configured': True, 'source': 'adsb.lol', 'area': area,
              'fetchedAt': stamp, 'ac': ac, 'total': len(ac), 'quotaLeft': 812}
    if state['mode'] == 'error':
        result.update(ac=[], total=0, fetchedAt=None, error='adsb.lol: HTTP 503')
    elif state['mode'] == 'quota':
        until = datetime.fromtimestamp((now + 600_000) / 1000, timezone.utc).isoformat()
        result.update(ac=[], total=0, fetchedAt=None, retryAt=until, error='adsb.lol rate limit')
    elif state['mode'] == 'empty':
        result.update(ac=[], total=0)
    elif state['mode'] == 'malformed-empty':
        result.update(ac=[], total=0, fetchedAt=None)
    elif state['mode'] == 'network':
        route.abort('failed')
        return
    state['hits'].append(route.request.url)
    route.fulfill(status=200, content_type='application/json', body=json.dumps(result))


def new_page(browser, *, tablet=False, lang='en'):
    ctx = browser.new_context(viewport={'width': 1024 if tablet else 1440,
                                        'height': 768 if tablet else 1000},
                              has_touch=tablet)
    # The local bundle and its map assets are permitted; external tile/data
    # servers are blocked so the regression cannot consume a provider quota.
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/')
              else r.fulfill(status=204, body=''))
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.clock.install(time=START)
    page.clock.pause_at(START + timedelta(seconds=1))
    state = {'mode': 'good', 'version': 0, 'hits': []}

    def api(route):
        parsed = urlparse(route.request.url)
        q = parse_qs(parsed.query)
        if parsed.path == '/api/tracks' and q.get('what') == ['traffic']:
            snapshot(route, page, state)
            return
        if q.get('what', [''])[0] in ('fr24', 'fr24ap'):
            paid_requests.append(route.request.url)
        ids = q.get('ids', [''])[0].split(',')
        if parsed.path in ('/api/wx', '/api/atis'):
            body = {'stations': {}, 'sources': []}
        elif parsed.path == '/api/notam':
            body = {'perSite': {i: {'ok': True} for i in ids}, 'rsc': {}, 'notams': [],
                    'removed': {'expired': [], 'cancelled': [], 'replaced': []}}
        elif parsed.path == '/api/demand':
            body = {'airports': {i: {'ok': False, 'covered': False, 'error': 'mock unavailable'} for i in ids}}
        elif parsed.path == '/api/wms-times':
            body = {'layers': []}
        elif q.get('what') == ['trace']:
            body = {'configured': True, 'traces': [], 'none': [], 'asked': 0, 'skipped': []}
        else:
            body = {'ok': True, 'version': 'traffic-regression', 'sources': []}
        route.fulfill(status=200, content_type='application/json', body=json.dumps(body))

    page.route('**/api/**', api)
    persisted = {'state': {'prefs': {'demo': False, 'lang': lang, 'view': 'map',
                                    'timeMode': 'utc', 'refreshSec': 0},
                           'layerPrefs': {'base': 'aviation', 'on': {'traffic': True},
                                          'panel': True, 'opacity': {}, 'saved': [], 'kmlOn': {},
                                          'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {},
                                          'traffic': {'every': 30, 'trail': 5},
                                          'view': {'lat': 43.7, 'lon': -79.6, 'zoom': 8}}}, 'version': 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(persisted))});")
    page.goto(BASE + '/', wait_until='networkidle')
    page.clock.run_for(250)
    pump_until(page, lambda: count(page) == 2)
    return ctx, page, state


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH')
                                or shutil.which('google-chrome') or shutil.which('chromium'),
                                args=['--no-sandbox'])
    ctx, page, state = new_page(browser)
    marker = '.ac:has(i[data-ac="STABLE01"])'
    check('Initial live snapshot draws two airborne aircraft', count(page) == 2)
    page.locator(marker).dispatch_event('mouseover')
    pump_until(page, lambda: page.locator('.ac-tip').count() > 0)
    page.evaluate("window.savedMarker = document.querySelector('.ac:has(i[data-ac=\"STABLE01\"])'); window.savedTransform = savedMarker.style.transform;")
    state['version'] = 1
    initial_requests = len(state['hits'])
    advance(page, 31_000)
    pump_until(page, lambda: len(state['hits']) > initial_requests)
    check('A refresh retains the same marker DOM element', page.evaluate('savedMarker === document.querySelector(\'.ac:has(i[data-ac="STABLE01"])\')'))
    check('The retained marker receives the new position and altitude',
          page.evaluate('savedMarker.style.transform !== savedTransform')
          and '350' in page.locator(marker + ' .ac-l').inner_text())
    check('The open tooltip stays open and updates with the observed data',
          page.locator('.ac-tip').count() == 1 and 'FL350' in page.locator('.ac-tip').inner_text())
    page.locator(marker).dispatch_event('mouseout')
    page.locator(marker).dispatch_event('click')
    pump_until(page, lambda: page.locator('.fr24-card').count() > 0)
    check('Clicking an updated marker uses current aircraft data', 'FL350' in page.locator('.fr24-card').inner_text())
    page.locator('.leaflet-popup-close-button').dispatch_event('click')

    page.locator('.leaflet-control-zoom-in').click()
    page.clock.run_for(1800)
    page.locator('.leaflet-control-zoom-out').click()
    page.clock.run_for(1800)
    check('Zooming preserves aircraft marker identity', page.evaluate('savedMarker === document.querySelector(\'.ac:has(i[data-ac="STABLE01"])\')'))
    n = len(state['hits'])
    box = page.locator('.mapbox').bounding_box()
    x, y = box['x'] + 65, box['y'] + box['height'] * .35
    page.mouse.move(x, y)
    page.mouse.down()
    for step in range(1, 11):
        page.mouse.move(x + 32 * step, y + 8 * step)
        page.clock.run_for(20)
    page.mouse.up()
    page.clock.run_for(2500)
    pump_until(page, lambda: len(state['hits']) > n)
    check('Panning requests the changed area without replacing marker elements',
          state['hits'][-1] != state['hits'][0]
          and page.evaluate('savedMarker === document.querySelector(\'.ac:has(i[data-ac="STABLE01"])\')'))

    state['mode'] = 'error'
    advance(page, 31_000)
    pump_until(page, lambda: page.locator('.tf-panel').get_attribute('data-state') == 'error')
    status = page.locator('.tf-status').inner_text()
    check('A failed refresh retains the last observed aircraft and their age',
          count(page) == 2 and '2 aircraft shown' in status and 'updated' in status and 'HTTP 503' in status, status)
    check('Retained aircraft are visibly marked stale', page.locator('.ac-stale').count() == 2
          and 'Last known positions' in status)
    page.locator('[data-layers-btn]').click()
    badge = page.locator('.tf-map-warning')
    check('Last known positions carry a UTC timestamp even with Layers closed',
          not page.locator('.layerpanel').count() and badge.is_visible()
          and 'Last known positions' in badge.inner_text() and badge.inner_text().endswith('Z'))
    page.locator('[data-layers-btn]').click()
    check('Repeated updates keep one traffic trail canvas', page.locator('.leaflet-overlay-pane canvas').count() == 1)

    state['mode'] = 'quota'
    advance(page, 31_000)
    pump_until(page, lambda: page.locator('.tf-panel').get_attribute('data-state') == 'quota')
    check('Rate limiting also retains the bounded last snapshot', count(page) == 2
          and 'rate limit reached' in page.locator('.tf-status').inner_text())
    n = len(state['hits'])
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.locator('.leaflet-control-zoom-in').click()
    page.clock.run_for(2000)
    check('Visibility and zoom cannot bypass the provider retry time', len(state['hits']) == n)
    advance(page, 61_000)
    check('Old aircraft expire after 120 seconds even during a long retry wait', count(page) == 0
          and len(state['hits']) == n, page.locator('.tf-status').inner_text())
    check('Expired traffic is explicitly unavailable on the map', 'Updates unavailable' in badge.inner_text())

    state['mode'] = 'good'
    advance(page, 600_000)
    pump_until(page, lambda: count(page) == 2)
    check('Traffic recovers automatically when the retry wait ends', page.locator('.tf-panel').get_attribute('data-state') == 'ok'
          and page.locator('.ac-stale').count() == 0 and not badge.count())
    state['mode'] = 'malformed-empty'
    advance(page, 31_000)
    pump_until(page, lambda: page.locator('.tf-panel').get_attribute('data-state') == 'error')
    check('A malformed empty response preserves the previous snapshot as stale', count(page) == 2
          and page.locator('.ac-stale').count() == 2)
    state['mode'] = 'empty'
    advance(page, 31_000)
    pump_until(page, lambda: count(page) == 0)
    check('A valid empty snapshot immediately clears aircraft', page.locator('.tf-panel').get_attribute('data-state') == 'ok')
    state['mode'] = 'good'
    advance(page, 31_000)
    pump_until(page, lambda: count(page) == 2)
    page.get_by_role('radiogroup', name='Altitude').get_by_role('radio', name='≥ FL180').click()
    check('Altitude filter still removes the lower aircraft', count(page) == 1 and page.locator('.ac i[data-ac="STABLE01"]').count() == 1)
    page.get_by_role('radiogroup', name='Altitude').get_by_role('radio', name='All', exact=True).click()
    page.locator('.tf-gnd input').check()
    check('Ground filter remains available', count(page) == 3 and page.locator('.ac-gnd').count() == 1)
    layer_box(page, 'traffic').uncheck()
    n = len(state['hits'])
    advance(page, 121_000)
    check('Disabling the layer removes aircraft and its canvas and stops polling', count(page) == 0
          and page.locator('.leaflet-overlay-pane canvas').count() == 0 and len(state['hits']) == n)
    layer_box(page, 'traffic').check()
    pump_until(page, lambda: count(page) == 3)
    check('Enabling the layer again fetches and redraws traffic', len(state['hits']) == n + 1)
    ctx.close()

    ctx, page, state = new_page(browser, tablet=True, lang='fr')
    check('iPad layout draws traffic without page overflow', count(page) == 2
          and page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
    state['mode'] = 'network'
    advance(page, 31_000)
    pump_until(page, lambda: page.locator('.tf-panel').get_attribute('data-state') == 'error')
    check('iPad network loss keeps marked last positions with French status', count(page) == 2
          and page.locator('.ac-stale').count() == 2
          and 'aéronefs affichés' in page.locator('.tf-status').inner_text()
          and 'Échec de la connexion' in page.locator('.tf-status').inner_text())
    badge = page.locator('.tf-map-warning')
    check('French warning is clear of the tablet layer panel', 'Dernières positions connues' in badge.inner_text()
          and badge.bounding_box()['x'] + badge.bounding_box()['width'] < page.locator('.layerpanel').bounding_box()['x'])
    review = os.environ.get('VIGIE_REVIEW_DIR')
    if review:
        Path(review).mkdir(parents=True, exist_ok=True)
        page.locator('.tf-panel').evaluate('(el) => el.scrollIntoView({block: "start"})')
        page.clock.run_for(50)
        page.screenshot(path=str(Path(review) / 'traffic-stale-ipad.png'))
    ctx.close()
    check('No paid Flightradar24 request was made', not paid_requests, paid_requests)
    check('No browser JavaScript errors', not errors, errors)
    browser.close()

passed = sum(ok for _, ok in checks)
print(json.dumps({'pass': passed, 'fail': len(checks) - passed}))
sys.exit(0 if passed == len(checks) else 1)
