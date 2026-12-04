"""Map: waypoints & navaids layer (1.36). The FAA and DAH answers are invented (routed in the browser); the
Canadian navaids bundled from OurAirports load as in production. Usage: python3 e2e/map_nav.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright
from layers_helper import layer_box, layer_row

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

# invented records around 45.5N 74.0W (flags: 1 low, 2 high, 4 compulsory, 8 Canada)
FAA = {'kind': 'navdata', 'fetchedAt': '2026-12-04T20:00:00.000Z', 'stale': False, 'source': 'FAA (test)', 'updated': '2026-10-29',
       'points': [['TESTA', 45.5, -74.0, 1, 'f'], ['TESTB', 45.62, -74.25, 2 | 4, 'r'], ['TESTC', 45.38, -73.8, 1 | 2, 'c']],
       'navaids': [['TVR', 'TESTVILLE', 'VORTAC', 45.45, -74.35, 3, '113.90', '86X']]}
DAH = {'configured': True, 'issue': 999, 'effective': '2026-10-29', 'next': '2026-12-24',
       'fixes': [['DAHFX', 'QC', 45.7, -73.7], ['TESTA', 'QC', 45.5005, -74.0005]], 'navaids': [['Nowhere', 'QC', 'NDB', 45.3, -74.6]]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def new_page(prefs=None, lang='en', faa=FAA, dah=DAH, faa_status=200, view=None, size=(1440, 1000)):
        ctx = b.new_context(viewport={'width': size[0], 'height': size[1]})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        # no fixed clock here: Leaflet's fly-to animation needs time to pass
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        page.route('**/api/airspace?kind=navdata**', lambda r: r.fulfill(status=faa_status, content_type='application/json', body=json.dumps(faa if faa_status == 200 else {'error': 'fetch failed'})))
        page.route('**/api/tiers?what=navdah', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(dah)))
        lp = {'base': 'auto', 'on': {'nav': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'panel': True}
        if view: lp['view'] = view
        st = {'state': {'prefs': {'lang': lang, 'view': 'map', 'timeMode': 'utc', **(prefs or {})}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        return ctx, page

    def painted(page):
        return page.evaluate("""(() => { const c = document.querySelector('.nav-canvas'); if (!c) return -1;
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; })()""")

    def hover_centre(page):
        box = page.locator('.mapbox').bounding_box()
        page.mouse.move(box['x'] + box['width'] / 2 + 40, box['y'] + box['height'] / 2 + 40); time.sleep(.2)
        page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2); time.sleep(.4)
        t = page.locator('.leaflet-tooltip.nav-tip')
        return t.inner_text() if t.count() else ''

    # ---------------------------------------------------------------- the layer, zoomed out
    ctx, page = new_page(view={'lat': 52, 'lon': -92, 'zoom': 4})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    row = layer_row(page, 'nav')
    check('"Waypoints & navaids" is a layer under Airspace & charts', row.count() == 1 and 'Waypoints & navaids' in row.inner_text(), row.inner_text()[:80] if row.count() else '')
    check('Structure choice Low / High / Both, Both by default', [x.inner_text() for x in row.locator('[data-nav-strata]').all()] == ['Low', 'High', 'Both'] and row.locator('[data-nav-strata=both]').get_attribute('aria-checked') == 'true')
    check('Waypoints and navaids can each be turned off', row.locator('[data-nav-pts]').is_checked() and row.locator('[data-nav-aids]').is_checked())
    check('At zoom 4 the panel says to zoom in, with the thresholds', row.locator('[data-nav-zoomhint]').count() == 1 and 'navaids from zoom 5, waypoints from zoom 6 (now 4)' in row.locator('[data-nav-zoomhint]').inner_text(), row.locator('[data-nav-zoomhint]').inner_text() if row.locator('[data-nav-zoomhint]').count() else '')
    check('Counts shown: 4 points (3 FAA + 1 DAH only)', ' '.join(row.locator('[data-nav-pts]').locator('xpath=..').inner_text().split()) == 'Waypoints & fixes 4', row.locator('.nv-kinds').inner_text())
    aids = int(''.join(ch for ch in row.locator('[data-nav-aids]').locator('xpath=..').inner_text().split()[-1] if ch.isdigit()) or 0)
    check('Navaids: the FAA one, the DAH-only one and the Canadian OurAirports list (600+)', aids > 600, aids)
    check('High-structure gap for Canada is stated', row.locator('[data-nav-gap]').count() == 1 and 'licensed' in row.locator('[data-nav-gap]').inner_text())
    src = row.locator('.nv-src')
    src.locator('summary').click(); time.sleep(.2)
    st = src.inner_text()
    check('Sources: FAA data date, DAH issue and validity, OurAirports read date', '29 Oct 2026' in st and 'issue 999' in st and '24 Dec 2026' in st and 'OurAirports' in st and 'not official' in st, st[:300])
    check('"Not for navigation" stated', 'not for navigation' in st.lower())
    check('Nothing is painted below the zoom thresholds… except navaids from zoom 5 (zoom 4: none)', painted(page) == 0, painted(page))

    # ---------------------------------------------------------------- find, zoom, hover, click
    find = row.locator('[data-nav-find]')
    find.fill('test'); time.sleep(.3)
    labels = [x.inner_text() for x in row.locator('.nv-found button').all()]
    check('Find lists matching points and navaids', 'TESTA' in labels and any('TESTVILLE' in l for l in labels), labels)
    row.locator('.nv-found button', has_text='TESTA').first.click(); time.sleep(1.6)
    pop = page.locator('.leaflet-popup.nav-pop')
    check('Find flies to the point and opens its details', pop.count() == 1 and 'TESTA' in pop.inner_text(), pop.inner_text() if pop.count() else '')
    ptxt = pop.inner_text() if pop.count() else ''
    check('Details: kind, structure, coordinates, source with the DAH position and FAA offset', 'Fix / reporting point' in ptxt and 'Low structure' in ptxt and 'N45°30' in ptxt and 'Designated Airspace Handbook' in ptxt and 'FAA position' in ptxt, ptxt)
    check('Points are painted at zoom 9', painted(page) > 200, painted(page))
    page.keyboard.press('Escape'); page.locator('.leaflet-popup-close-button').click() if page.locator('.leaflet-popup-close-button').count() else None; time.sleep(.2)
    tip = hover_centre(page)
    check('Hovering a point shows its details', 'TESTA' in tip, tip)
    check('The pointer changes over a point', 'nav-hover' in (page.locator('.leaflet-container').get_attribute('class') or ''))
    row.locator('[data-nav-strata=hi]').click(); time.sleep(.5)
    tip = hover_centre(page)
    check('High only: the low-only point is no longer drawn or hoverable', 'TESTA' not in tip, tip)
    check('High is remembered in the prefs', page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.layerPrefs.nav.strata") == 'hi')
    row.locator('[data-nav-strata=lo]').click(); time.sleep(.4)
    check('Low: the Canada-high note goes away', row.locator('[data-nav-gap]').count() == 0)
    row.locator('[data-nav-pts]').uncheck(); time.sleep(.4)
    tip = hover_centre(page)
    check('Waypoints off: the point is gone, navaids stay', 'TESTA' not in tip and painted(page) > 0, (tip, painted(page)))
    row.locator('[data-nav-pts]').check(); time.sleep(.3)
    find.fill('tvr'); find.press('Enter'); time.sleep(1.4)
    pop = page.locator('.leaflet-popup.nav-pop')
    pt = pop.inner_text() if pop.count() else ''
    check('Enter in Find goes to the first match: VORTAC with frequency and channel', 'TVR' in pt and 'VORTAC' in pt and '113.90 MHz' in pt and 'ch 86X' in pt, pt)
    layer_box(page, 'nav').uncheck(); time.sleep(.4)
    check('Turning the layer off removes the canvas', page.locator('.nav-canvas').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- failures are said, not hidden
    ctx, page = new_page(faa_status=502, dah={'configured': False}, view={'lat': 45.5, 'lon': -74, 'zoom': 9})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    row = layer_row(page, 'nav')
    stt = row.locator('[data-nav-status]').inner_text()
    check('FAA unavailable is said, with Retry', 'FAA data unavailable' in stt and row.locator('[data-nav-status] button', has_text='Retry').count() == 1, stt)
    check('DAH not configured is said', 'not configured' in stt, stt)
    check('The Canadian navaids still draw without the FAA and DAH', painted(page) > 0, painted(page))
    ctx.close()

    # ---------------------------------------------------------------- expired DAH, French
    old = dict(DAH, next='2026-12-01')
    ctx, page = new_page(lang='fr', dah=old, view={'lat': 45.5, 'lon': -74, 'zoom': 9})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    row = layer_row(page, 'nav')
    txt = row.inner_text()
    check('French: layer and structure in French', 'Points et aides à la navigation' in txt and 'Basse' in txt and 'Haute' in txt and 'Les deux' in txt, txt[:200])
    check('An expired DAH issue is flagged', row.locator('[data-nav-dah-old]').count() == 1 and 'expiré' in row.locator('[data-nav-dah-old]').inner_text())
    tip = hover_centre(page)
    check('French hover text', 'Repère / point de compte rendu' in tip and 'Structure basse' in tip, tip)
    ctx.close()

    # ---------------------------------------------------------------- phone
    ctx, page = new_page(view={'lat': 45.5, 'lon': -74, 'zoom': 9}, size=(390, 844))
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    row = layer_row(page, 'nav')
    over = page.evaluate("(() => { const p = document.querySelector('.nv-panel'); return p ? p.scrollWidth - p.clientWidth : -1; })()")
    check('Phone: the panel fits its width', over == 0, over)
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

failed = [n for n, ok in res if not ok]
print(f'\n{len(res) - len(failed)}/{len(res)} passed')
sys.exit(1 if failed else 0)
