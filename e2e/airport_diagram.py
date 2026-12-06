"""Airport diagram (1.43): runway card "Diagram" and the map layer "Airport diagrams", closures from the NOTAMs.
Demo data (CYUL: RWY 06R/24L closure, TWY B BTN TWY A AND TWY C) with an invented OSM geometry routed in place of
/api/airspace?kind=aerodrome. Usage: python3 e2e/airport_diagram.py [base_url]"""
import json, math, sys, time
from playwright.sync_api import sync_playwright
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from layers_helper import layer_box

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

LAT0, LON0 = 45.4706, -73.7408
BUNDLED_06L = [e for a in json.load(open('src/data/airports.json'))['airports'] if a['icao'] == 'CYUL' for r in a['runways'] for e in r['ends'] if e['id'] == '06L'][0]['hdgTrue'] % 180
def cl_axis(pg, key):
    """Axis (0–180°) of an extended centreline on screen, from its first two SVG points (Mercator keeps angles)."""
    d = pg.evaluate(f"() => {{ const p = document.querySelector('path.rwcl-{key}'); return p && p.getAttribute('d'); }}")
    if not d: return None
    import re
    n = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', d)[:4]]
    if len(n) < 4 or (n[0], n[1]) == (n[2], n[3]): return None
    return round(math.degrees(math.atan2(n[2] - n[0], -(n[3] - n[1]))) % 180, 1)
def ll(x, y): return [round(LON0 + x / (111320 * math.cos(math.radians(LAT0))), 6), round(LAT0 + y / 110540, 6)]
def line(*pts): return [v for p in pts for v in ll(*p)]
# two parallel runways 06L/24R (north) and 06R/24L (south), taxiway B parallel between them, A and C crossing B
WAYS = [
    {'k': 'rwy', 'ref': '06L/24R', 'w': 60, 'c': line((-1500, 600), (1500, 1400))},
    {'k': 'rwy', 'ref': '06R/24L', 'w': 60, 'c': line((-1500, -600), (1500, 200))},
    {'k': 'twy', 'ref': 'B', 'c': line((-1200, 200), (-400, 400), (400, 600), (1200, 800))},
    {'k': 'twy', 'ref': 'A', 'c': line((-400, -300), (-400, 400), (-400, 900))},
    {'k': 'twy', 'ref': 'C', 'c': line((400, -100), (400, 600), (400, 1200))},
    {'k': 'twy', 'ref': 'D', 'c': line((1000, 0), (1000, 1100))},
    {'k': 'tl', 'ref': '', 'c': line((-1200, -800), (-600, -800))},
    {'k': 'apron', 'ref': '', 'area': True, 'c': line((-1300, -1200), (-200, -1200), (-200, -800), (-1300, -800), (-1300, -1200))},
    {'k': 'term', 'ref': '', 'area': True, 'c': line((-1100, -1400), (-500, -1400), (-500, -1250), (-1100, -1250), (-1100, -1400))},
]
ADM = {'icao': 'CYUL', 'fetchedAt': '2026-12-05T00:00:00Z', 'source': '© OpenStreetMap contributors (ODbL), via the Overpass API', 'ways': WAYS}
# the build-time snapshot (public/adm/index.json, CYUL.json): fresh by default; 'old' = 40 days; the server can fail
MODE = {'snap': 'fresh', 'api': 'ok'}
def iso_days_ago(n): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - n * 86400))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs, calls, snaps = [], [], []
    def page_for(view='ops', lang='en', w=1440, extra=None):
        ctx = b.new_context(viewport={'width': w, 'height': 1000})
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        def route(r):
            calls.append(r.request.url)
            ok = 'icao=CYUL' in r.request.url and MODE['api'] == 'ok'
            r.fulfill(status=200, content_type='application/json', body=json.dumps({**ADM, 'fetchedAt': iso_days_ago(0)} if ok else {**ADM, 'icao': 'X', 'ways': [], 'error': 'busy'}))
        def snap(r):
            snaps.append(r.request.url)
            if '/adm/index.json' in r.request.url:
                r.fulfill(status=200, content_type='application/json', body=json.dumps({'CYUL': '2026-12-05'} if MODE['snap'] != 'none' else {})); return
            if '/adm/CYUL.json' in r.request.url and MODE['snap'] != 'none':
                r.fulfill(status=200, content_type='application/json', body=json.dumps({**ADM, 'fetchedAt': iso_days_ago(40 if MODE['snap'] == 'old' else 2)}))
            else: r.fulfill(status=404, body='')
        pg.route('**/api/airspace?kind=aerodrome*', route)
        pg.route('**/adm/*.json', snap)
        pg.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        prefs = {'demo': True, 'lang': lang, 'view': view, 'timeMode': 'utc', 'selected': 'CYUL', **(extra or {})}
        st = {'state': {'prefs': prefs}, 'version': 2}
        if view == 'map':
            st['state']['layerPrefs'] = {'base': 'light', 'view': {'lat': LAT0, 'lon': LON0, 'zoom': 13}, 'on': {}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'panel': True}
        pg.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        pg.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
        return ctx, pg

    ctx, pg = page_for()
    btn = pg.locator('[data-adm-toggle="CYUL"]')
    check('Runway card: "Diagram" button', btn.count() == 1 and 'Diagram' in btn.inner_text(), btn.inner_text() if btn.count() else '')
    btn.click(); pg.wait_for_timeout(1500)  # lets the route handlers run (time.sleep would block them)
    check('Monitored airport: the build-time snapshot is used, no server call', [u.rsplit('/', 1)[1] for u in snaps] == ['index.json', 'CYUL.json'] and not [c for c in calls if 'icao=CYUL' in c], f'{snaps} / {len(calls)} server')
    panel = pg.locator('[data-adm="CYUL"]')
    check('Diagram drawn: runways, taxiways, apron, terminal', panel.locator('.adm-rwy').count() == 2 and panel.locator('.adm-twy').count() == 4 and panel.locator('.adm-apron').count() == 1 and panel.locator('.adm-term').count() == 1)
    check('Runways in use (ATIS: 06L and 06R) in blue', panel.locator('.adm-rwy.inuse').count() == 2)
    ends = sorted(panel.locator('.adm-rlab').evaluate_all('els => els.map(e => e.textContent)'))
    check('Runway end designators at the right ends (06L / 24R …)', ends == ['06L', '06R', '24L', '24R'], ends)
    x = {e.get_attribute('data-adm-closure'): e.get_attribute('class') for e in panel.locator('[data-adm-closure]').all()}
    check('TWY B closure drawn on B only between A and C; RWY 06R/24L closure drawn', 'twy B' in x and 'rwy 06R/24L' in x, x)
    seg = pg.evaluate("""() => { const q = s => document.querySelector(`[data-adm="CYUL"] ${s}`).getBBox(); const b = q('[data-adm-closure="twy B"]'), a = [...document.querySelectorAll('[data-adm="CYUL"] .adm-twy')].map(e => e.getBBox()); return [Math.round(b.x), Math.round(b.width), a.map(x => Math.round(x.x))]; }""")
    check('…the B stretch runs from A to C (800 m), not the whole of B (2,400 m)', abs(seg[1] - 800) < 5 and seg[0] in seg[2], seg)
    lst = ' '.join(pg.locator('[data-adm-list]').inner_text().split())
    check('Closures listed with times and NOTAM numbers', 'TWY B between TWY A and TWY C' in lst and 'E7499/26' in lst and 'RWY 06R/24L' in lst and 'E7504/26' in lst, lst[:240])
    check('State colour classes: closed now / within 24 h', all(any(s in (c or '') for s in ['now', 'later']) for c in x.values()), x)
    check('Labels: closed taxiway named in its closure colour', 'B' in pg.locator('[data-adm="CYUL"] .adm-tlab.closed').evaluate_all('els => els.map(e => e.textContent)'))
    check('Source line: OpenStreetMap, not an official chart', 'OpenStreetMap' in panel.inner_text() and 'not an official chart' in panel.inner_text())
    # enlarge: zoom with the wheel
    pg.click('[data-adm-big]'); time.sleep(.5)
    big = pg.locator('.drawer .adm-svg')
    vb0 = big.get_attribute('viewBox')
    bb = big.bounding_box(); pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); pg.mouse.wheel(0, -400); time.sleep(.3)
    check('Enlarged view zooms with the wheel', big.get_attribute('viewBox') != vb0, f'{vb0} → {big.get_attribute("viewBox")}')
    check('Enlarged view shows every taxiway label', sorted(pg.locator('.drawer .adm-tlab').evaluate_all('els => els.map(e => e.textContent)')) == ['A', 'B', 'C', 'D'])
    pg.keyboard.press('Escape'); time.sleep(.3)
    ctx.close()

    # snapshot over 30 days old: the server is asked; if it is busy, the old copy is shown and says so
    MODE.update(snap='old', api='ok'); calls.clear()
    ctx, pg = page_for(); pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    src = pg.locator('[data-adm="CYUL"] .adm-src').inner_text()
    check('Snapshot over 30 days old: refreshed from the server', len([c for c in calls if 'icao=CYUL' in c]) == 1 and iso_days_ago(0)[:10] in src and 'busy' not in src, src)
    ctx.close()
    MODE.update(snap='old', api='fail'); calls.clear()
    ctx, pg = page_for(); pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    src = pg.locator('[data-adm="CYUL"] .adm-src').inner_text()
    check('…server busy: the old copy is drawn, dated, and the source line says so', pg.locator('[data-adm="CYUL"] .adm-rwy').count() == 2 and iso_days_ago(40)[:10] in src and 'busy' in src, src)
    ctx.close()
    MODE.update(snap='fresh', api='ok')

    # map layer
    ctx, pg = page_for('map')
    layer_box(pg, 'runways').check(); pg.wait_for_timeout(300)
    layer_box(pg, 'adm').check(); pg.wait_for_timeout(2500)
    pn = pg.locator('[data-adm-panel]')
    check('Map: "Airport diagrams" layer with a legend; CYUL shown', pn.count() == 1 and 'CYUL' in pn.inner_text() and 'closed now' in pn.inner_text(), ' '.join(pn.inner_text().split()) if pn.count() else '')
    painted = pg.evaluate("""(() => { let n = 0; for (const c of document.querySelectorAll('.leaflet-overlay-pane canvas')) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) n++; } return n; })()""")
    reds = painted
    amb = pg.evaluate("""(() => { let n = 0; for (const c of document.querySelectorAll('.leaflet-overlay-pane canvas')) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] > 230 && d[i + 1] > 140 && d[i + 1] < 175 && d[i + 2] < 30) n++; } return n; })()""")
    check('Map: closures painted (red now / amber within 24 h)', reds + amb > 50, f'red {reds} amber {amb}')
    # runway layer drawn on the diagram's own runways (1.44.1): the bundled runway is replaced, its centreline follows
    # the diagram's runway (invented 06L/24R here runs at 75.1°, the bundled one does not)
    check('Map: no bundled runway body under the diagram (CYUL 06L/24R)', pg.locator('path.rwb-CYUL-06L').count() == 0 and pg.locator('path.rw-body').count() > 0)
    b_on = cl_axis(pg, 'CYUL-06L')
    pg.screenshot(path='/tmp/shots/adm_rw_align.png')
    check('Map: the 06L centreline follows the diagram’s runway (75°)', b_on is not None and abs(b_on - 75.1) < 1.5 and pg.locator('path.rwcl-CYUL-06L.osm').count() == 1, b_on)
    labs = pg.locator('.adm-maplab').all_inner_texts()
    check('Map: taxiway labels from zoom 12, the closed one in red', sorted(labs) == ['A', 'B', 'C', 'D'] and pg.locator('.adm-maplab span.closed').count() == 1, labs)
    pg.locator('.leaflet-control-zoom-out').click(); time.sleep(.6); pg.locator('.leaflet-control-zoom-out').click(); time.sleep(.6); pg.locator('.leaflet-control-zoom-out').click(); time.sleep(1)
    check('Map: below zoom 11 the diagrams are hidden and the panel says to zoom in', pg.locator('.adm-maplab').count() == 0 and 'Zoom in' in pg.locator('[data-adm-panel]').inner_text())
    check('Map: …and the runway is drawn again, on the diagram’s geometry', pg.locator('path.rwb-CYUL-06L').count() == 1 and abs((cl_axis(pg, 'CYUL-06L') or 0) - 75.1) < 1.5)
    ctx.close()
    # without the diagram the bundled thresholds are used, as before
    ctx, pg = page_for('map'); pg.wait_for_timeout(1500)
    layer_box(pg, 'runways').check(); pg.wait_for_timeout(800)
    b_off = cl_axis(pg, 'CYUL-06L')
    check('Map without the diagram: bundled runway (not the diagram’s)', b_off is not None and abs(b_off - BUNDLED_06L) < 1.5 and pg.locator('path.rwcl-CYUL-06L.osm').count() == 0, (b_off, BUNDLED_06L))
    ctx.close()

    # French
    ctx, pg = page_for(lang='fr')
    pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    t = ' '.join(pg.locator('[data-adm="CYUL"]').inner_text().split())
    check('French: Plan de l’aéroport, TWY B entre TWY A et TWY C', 'PLAN DE L’AÉROPORT' in t.upper() and 'TWY B entre TWY A et TWY C' in t, t[:200])
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
