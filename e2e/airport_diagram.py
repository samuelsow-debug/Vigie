"""Airport diagram (1.43; redrawn in 1.57): runway card "Diagram" and the map layer "Airport diagrams", closures from
the NOTAMs; pavement to scale, a sign on every named taxiway, zoom with the wheel, the buttons, two fingers.
Demo data (CYUL: RWY 06R/24L closure, TWY B BTN TWY A AND TWY C) with an invented OSM geometry routed in place of
/api/airspace?kind=aerodrome and of the build-time snapshot. Usage: python3 e2e/airport_diagram.py [base_url]"""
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
# what the fuller extract of 1.57 adds: the boundary, holding bars, stands (21 with its lead-in line), gates (22 is
# stand 22's, G9 has no stand), a hangar, a named taxilane, a taxiway mapped without a name (361 m)
EXTRA = [
    {'k': 'bound', 'ref': '', 'area': True, 'c': line((-2500, -2000), (2500, -2000), (2500, 2200), (-2500, 2200), (-2500, -2000))},
    {'k': 'hold', 'ref': '', 't': 'r', 'c': line((-411, 300), (-389, 300))},
    {'k': 'hold', 'ref': '', 'c': line((389, 500), (411, 500))},
    {'k': 'stand', 'ref': '21', 'c': line((-1000, -1000))}, {'k': 'stand', 'ref': '22', 'c': line((-900, -1000))},
    {'k': 'stand', 'ref': '21', 'c': line((-1000, -1040), (-1000, -960))},
    {'k': 'gate', 'ref': '22', 'c': line((-900, -1100))}, {'k': 'gate', 'ref': 'G9', 'c': line((-600, -1240))},
    {'k': 'bldg', 'ref': '', 'name': 'Invented Hangar', 'area': True, 'c': line((600, -900), (900, -900), (900, -700), (600, -700), (600, -900))},
    {'k': 'tl', 'ref': '', 'name': 'South Lane', 'c': line((-1200, -900), (-300, -900))},
    {'k': 'twy', 'ref': '', 'c': line((1000, 0), (1200, 300))},
]
ADM = {'v': 2, 'icao': 'CYUL', 'fetchedAt': '2026-12-05T00:00:00Z', 'source': '© OpenStreetMap contributors (ODbL), via the Overpass API', 'ways': WAYS + EXTRA}
# CYYC (demonstration NOTAM: RWY 11/29 closed to aircraft over a wingspan — a restricted runway): an invented layout
YYC = [a for a in json.load(open('src/data/airports.json'))['airports'] if a['icao'] == 'CYYC'][0]
def yl(x, y): return [round(YYC['lon'] + x / (111320 * math.cos(math.radians(YYC['lat']))), 6), round(YYC['lat'] + y / 110540, 6)]
def yline(*pts): return [v for p in pts for v in yl(*p)]
ADM_YYC = {'v': 2, 'icao': 'CYYC', 'fetchedAt': '2026-12-05T00:00:00Z', 'source': ADM['source'], 'ways': [
    {'k': 'rwy', 'ref': '11/29', 'w': 60, 'c': yline((-1200, 300), (1200, -300))},
    {'k': 'rwy', 'ref': '17R/35L', 'w': 60, 'c': yline((-800, 1500), (-800, -1500))},
    {'k': 'twy', 'ref': 'A', 'c': yline((-1200, 500), (1200, -100))},
]}
# a copy made before 1.57: the five kinds of then, no version
OLD = {k: v for k, v in ADM.items() if k != 'v'} | {'ways': WAYS}
# the build-time snapshot (public/adm2/index.json, CYUL.json): fresh by default; 'old' = 40 days; the server can fail;
# 'data': what the snapshot holds (the fuller form, or a copy of the earlier form)
MODE = {'snap': 'fresh', 'api': 'ok', 'data': ADM, 'fix': {}}
# corrections laid over the extract (1.58), invented like the layout: a taxiway the source lacks (N), the south half of
# D called D1, the taxiway without a name called E, an apron lane that no longer exists
def ring(x0, y0, x1, y1): return line((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))
FIX = {'CYUL': {'asof': '2026-12-01', 'chart': '2026-10-29',
                'add': [{'k': 'twy', 'ref': 'N', 'c': line((-800, 300), (-800, 800))}],
                'rename': [{'from': 'D', 'to': 'D1', 'in': ring(900, -50, 1100, 500)}, {'from': '', 'to': 'E', 'in': ring(950, -50, 1250, 350)}],
                'drop': [{'in': ring(-1250, -850, -550, -750)}]}}
def iso_days_ago(n): return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - n * 86400))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs, calls, snaps = [], [], []
    def page_for(view='ops', lang='en', w=1440, extra=None, h=1000, base='light', zoom=13):
        ctx = b.new_context(viewport={'width': w, 'height': h}, has_touch=True)
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        def route(r):
            calls.append(r.request.url)
            ok = 'icao=CYUL' in r.request.url and MODE['api'] == 'ok'
            r.fulfill(status=200, content_type='application/json', body=json.dumps({**ADM, 'fetchedAt': iso_days_ago(0)} if ok else {**ADM, 'icao': 'X', 'ways': [], 'error': 'busy'}))
        def snap(r):
            snaps.append(r.request.url)
            if '/adm2/index.json' in r.request.url:
                r.fulfill(status=200, content_type='application/json', body=json.dumps({'CYUL': '2026-12-05', 'CYYC': '2026-12-05'} if MODE['snap'] != 'none' else {})); return
            if '/adm2/CYYC.json' in r.request.url:
                r.fulfill(status=200, content_type='application/json', body=json.dumps({**ADM_YYC, 'fetchedAt': iso_days_ago(2)})); return
            if '/adm2/CYUL.json' in r.request.url and MODE['snap'] != 'none':
                r.fulfill(status=200, content_type='application/json', body=json.dumps({**MODE['data'], 'fetchedAt': iso_days_ago(40 if MODE['snap'] == 'old' else 2)}))
            else: r.fulfill(status=404, body='')
        pg.route('**/api/airspace?kind=aerodrome*', route)
        pg.route('**/adm2/*.json', snap)
        pg.route('**/api/tiers?what=admfix*', lambda r: r.fulfill(status=500, content_type='application/json', body='{"error":"down"}') if MODE['fix'] == 'fail' else r.fulfill(status=200, content_type='application/json', body=json.dumps({'configured': True, 'airports': MODE['fix']})))
        pg.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        prefs = {'demo': True, 'lang': lang, 'view': view, 'timeMode': 'utc', 'selected': 'CYUL', **(extra or {})}
        st = {'state': {'prefs': prefs}, 'version': 2}
        if view == 'map':
            st['state']['layerPrefs'] = {'base': base, 'view': {'lat': LAT0, 'lon': LON0, 'zoom': zoom}, 'on': {}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'panel': True}
        pg.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        pg.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
        return ctx, pg

    ctx, pg = page_for()
    btn = pg.locator('[data-adm-toggle="CYUL"]')
    check('Runway card: "Diagram" button', btn.count() == 1 and 'Diagram' in btn.inner_text(), btn.inner_text() if btn.count() else '')
    btn.click(); pg.wait_for_timeout(1500)  # lets the route handlers run (time.sleep would block them)
    check('Monitored airport: the build-time snapshot is used, no server call', [u.rsplit('/', 1)[1] for u in snaps] == ['index.json', 'CYUL.json'] and not [c for c in calls if 'icao=CYUL' in c], f'{snaps} / {len(calls)} server')
    panel = pg.locator('[data-adm="CYUL"]')
    svg = panel.locator('.adm-svg')
    n = lambda k: svg.get_attribute(f'data-adm-{k}')
    check('Diagram drawn: runways, taxiways and taxilanes as pavement, apron, terminal, hangar, airport grounds', panel.locator('.adm-rwy').count() == 2 and (n('twy'), n('tl')) == ('5', '2') and panel.locator('.adm-twy').count() >= 1 and panel.locator('.adm-tl').count() >= 1
          and panel.locator('.adm-apron').count() == 1 and panel.locator('.adm-term').count() == 1 and panel.locator('.adm-bldg').count() == 1 and panel.locator('.adm-bound').count() == 1, (n('twy'), n('tl'), n('holds'), n('stands')))
    wpx = svg.evaluate("e => { const p = e.querySelector('.adm-twy'), u = parseFloat(e.dataset.admScale); return [parseFloat(p.style.strokeWidth) / u, u]; }")
    check('Taxiways are pavement, not hairlines: at least 2.6 px wide when the whole airport is shown', wpx[0] >= 2.6, wpx)
    check('Runways in use (ATIS: 06L and 06R) in blue', panel.locator('.adm-rwy.inuse').count() == 2)
    ends = sorted(panel.locator('.adm-rlab').evaluate_all('els => els.map(e => e.textContent)'))
    check('Runway end designators at the right ends (06L / 24R …)', ends == ['06L', '06R', '24L', '24R'], ends)
    signs = panel.locator('.adm-tlab').evaluate_all('els => els.map(e => e.textContent)')
    check('A sign on every named taxiway in the card itself (A, B, C, D)', set(signs) == {'A', 'B', 'C', 'D'}, signs)
    OVERLAP = """root => { const r = [...root.querySelectorAll('.adm-tlab, .adm-rlab, .adm-nlab')].map(e => e.getBoundingClientRect()); let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (r[i].left < r[j].right - .5 && r[j].left < r[i].right - .5 && r[i].top < r[j].bottom - .5 && r[j].top < r[i].bottom - .5) n++; const s = root.getBoundingClientRect(); return [r.length, n, r.filter(x => x.left < s.left - .5 || x.right > s.right + .5 || x.top < s.top - .5 || x.bottom > s.bottom + .5).length]; }"""
    ov = svg.evaluate(OVERLAP)
    check('No name touches another, none is cut by the frame', ov[0] >= 8 and ov[1] == 0 and ov[2] == 0, ov)
    x = {e.get_attribute('data-adm-closure'): e.get_attribute('class') for e in panel.locator('[data-adm-closure]').all()}
    check('TWY B closure drawn on B only between A and C; RWY 06R/24L closure drawn', 'twy B' in x and 'rwy 06R/24L' in x, x)
    seg = pg.evaluate("""() => { const q = s => document.querySelector(`[data-adm="CYUL"] ${s}`).getBBox(), b = q('[data-adm-closure="twy B"]'), a = q('.adm-twy'); return [Math.round(b.width), Math.round(b.x + b.width / 2 - (a.x + a.width / 2)), Math.round(a.width)]; }""")
    check('…the B stretch runs from A to C (800 m, in the middle of the 2,400 m of taxiways), not the whole of B', abs(seg[0] - 800) < 5 and abs(seg[1]) < 5 and abs(seg[2] - 2400) < 5, seg)
    lst = ' '.join(pg.locator('[data-adm-list]').inner_text().split())
    check('Closures listed with times and NOTAM numbers', 'TWY B between TWY A and TWY C' in lst and 'E7499/26' in lst and 'RWY 06R/24L' in lst and 'E7504/26' in lst, lst[:240])
    check('State colour classes: closed now / within 24 h', all(any(s in (c or '') for s in ['now', 'later']) for c in x.values()), x)
    plain = panel.evaluate("""root => [[...root.querySelectorAll('[data-adm-closure]')].map(e => getComputedStyle(e).strokeDasharray), getComputedStyle(root.querySelector('.adm-legend .sw.later')).borderTopStyle, getComputedStyle(root.querySelector('.adm-legend .sw.restricted')).borderTopStyle]""")
    check('Closures in plain colour: no striped marking on the diagram or in its legend', all(d == 'none' for d in plain[0]) and plain[1] == 'solid' and plain[2] == 'solid', plain)
    check('Signs: the closed taxiway named in its closure colour', 'B' in pg.locator('[data-adm="CYUL"] .adm-tlab.closed').evaluate_all('els => els.map(e => e.textContent)'))
    lg = panel.locator('.adm-legend').inner_text()
    check('Source line: OpenStreetMap, not an official chart; legend explains the sign and the holding bar', 'OpenStreetMap' in panel.inner_text() and 'not an official chart' in panel.inner_text() and 'taxiway name' in lg and 'holding position' in lg, lg)
    # touching the small diagram opens the large one
    svg.click(position={'x': 60, 'y': 60}); pg.wait_for_timeout(400)
    check('The diagram of the card opens the large view when touched', pg.locator('.drawer.full .adm-svg.zoomable').count() == 1)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    # large view: zoom with the wheel, the buttons, two fingers, a double tap; drag to move
    pg.click('[data-adm-big]'); time.sleep(.5)
    big = pg.locator('.drawer .adm-svg')
    scale = lambda: float(big.get_attribute('data-adm-scale'))
    vbx = lambda: [float(v) for v in big.get_attribute('viewBox').split()]
    bb = big.bounding_box()
    check('Large view: nearly the whole window', bb['width'] > 1300 and bb['height'] > 600, bb)
    check('Large view: every named taxiway signed, nothing overlapping', set(pg.locator('.drawer .adm-tlab').evaluate_all('els => els.map(e => e.textContent)')) == {'A', 'B', 'C', 'D'} and big.evaluate(OVERLAP)[1] == 0)
    chips = pg.locator('[data-adm-chip]')
    check('Large view: the list of taxiways above the diagram (A, B, C, D, then what is drawn without a name: 361 m of taxiway and 600 m of apron lane), B in its closure colour', chips.evaluate_all('els => els.map(e => e.dataset.admChip)') == ['A', 'B', 'C', 'D', ''] and 'later' in (pg.locator('[data-adm-chip="B"]').get_attribute('class') or '') and '1.0 km' in pg.locator('[data-adm-chip=""]').inner_text(), chips.all_inner_texts())
    u0, vb0 = scale(), vbx()
    check('…"whole airport" button idle until the view is changed', pg.locator('[data-adm-zoom="fit"]').is_disabled())
    h0 = big.evaluate("e => e.querySelector('.adm-tlab rect').getBoundingClientRect().height")
    pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); pg.mouse.wheel(0, -400); time.sleep(.3)
    check('Zooms with the wheel', scale() < u0 and vbx() != vb0, f'{u0} → {scale()}')
    pg.click('[data-adm-zoom="in"]'); pg.wait_for_timeout(200); u1 = scale()
    pg.click('[data-adm-zoom="out"]'); pg.wait_for_timeout(200); u2 = scale()
    check('Zooms with the + and − buttons', u1 < u2 and abs(u2 / u1 - 1.6) < 0.02, (u1, u2))
    h1 = big.evaluate("e => e.querySelector('.adm-tlab rect').getBoundingClientRect().height")
    check('Compact signs keep their 12 px height at every scale', abs(h0 - 12) < .2 and abs(h1 - 12) < .2 and abs(h0 - h1) < .05, (h0, h1))
    v1 = vbx(); pg.mouse.move(bb['x'] + 300, bb['y'] + 300); pg.mouse.down(); pg.mouse.move(bb['x'] + 420, bb['y'] + 360, steps=4); pg.mouse.up(); pg.wait_for_timeout(150); v2 = vbx()
    check('Drag moves the diagram, at the same scale', abs((v1[0] - v2[0]) - 120 * scale()) < 2 and abs(v1[2] - v2[2]) < 0.2, (v1, v2))
    pg.click('[data-adm-zoom="fit"]'); pg.wait_for_timeout(200)
    check('"Whole airport" brings the first view back', abs(scale() - u0) < 0.01 and vbx() == vb0, (scale(), u0))
    # two fingers, through the browser's own touch input
    cdp = ctx.new_cdp_session(pg)
    cx, cy = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
    pts = lambda d: [{'x': cx - d, 'y': cy, 'id': 1}, {'x': cx + d, 'y': cy, 'id': 2}]
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': pts(60)})
    for d in (80, 100, 120): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': pts(d)}); pg.wait_for_timeout(40)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); pg.wait_for_timeout(200)
    check('Two fingers spread: zooms in by the same ratio (×2), about their middle', abs(u0 / scale() - 2) < 0.05 and abs((vbx()[0] + vbx()[2] / 2) - (vb0[0] + vb0[2] / 2)) < 2, (u0, scale()))
    up = scale()
    for _ in range(2):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': cx, 'y': cy, 'id': 1}]}); pg.wait_for_timeout(30)
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); pg.wait_for_timeout(90)
    pg.wait_for_timeout(200)
    check('Double tap: zooms in ×2', abs(up / scale() - 2) < 0.05, (up, scale()))
    check('Zoomed in: yellow centrelines and the holding bars appear', big.locator('.adm-cl').count() >= 1 and big.locator('.adm-hold').count() >= 2 and scale() < 3.4, scale())
    # down to the stands: numbers once each, the gate that has no stand of its number
    pg.click('[data-adm-zoom="fit"]'); pg.wait_for_timeout(150)
    names = big.locator('.adm-nlab').evaluate_all('els => els.map(e => e.textContent)')
    check('Whole airport: no stand numbers yet; the taxilane is named', big.locator('.adm-nlab.stand').count() == 0 and big.locator('.adm-nlab.gate').count() == 0 and 'South Lane' in names, names)
    sx, sy = big.evaluate("""e => { const r = e.getBoundingClientRect(), v = e.viewBox.baseVal, k = 111320 * Math.cos(45.4706 * Math.PI / 180); return [r.left + (-800 - v.x) / v.width * r.width, r.top + (1100 - v.y) / v.height * r.height]; }""")
    pg.mouse.move(sx, sy)
    for _ in range(9): pg.mouse.wheel(0, -120); pg.wait_for_timeout(40)
    pg.wait_for_timeout(300)
    stands = sorted(big.locator('.adm-nlab.stand').evaluate_all('els => els.map(e => e.textContent)')); gates = big.locator('.adm-nlab.gate').evaluate_all('els => els.map(e => e.textContent)')
    check('Close up (under 1.5 m per pixel): stands 21 and 22 numbered once each, gate G9 (gate 22 is stand 22’s)', scale() <= 1.5 and stands == ['21', '22'] and gates == ['G9'] and big.locator('.adm-stand').count() == 1, (scale(), stands, gates))
    check('…still nothing overlapping', big.evaluate(OVERLAP)[1] == 0, big.evaluate(OVERLAP))
    # the list: touch a name, the taxiway lights up and comes into view; touch it again to let go
    pg.click('[data-adm-zoom="fit"]'); pg.wait_for_timeout(150)
    pg.click('[data-adm-chip="D"]'); pg.wait_for_timeout(300)
    f = big.evaluate("e => { const p = e.querySelector('.adm-focus'), b = p && p.getBBox(), v = e.viewBox.baseVal; return p ? [p.dataset.admFocus, Math.round(b.height), Math.abs(b.x + b.width / 2 - (v.x + v.width / 2)) < 2 && Math.abs(b.y + b.height / 2 - (v.y + v.height / 2)) < 2, e.querySelectorAll('.adm-tlab.lit').length] : null; }")
    check('List: touching D lights up taxiway D (1,100 m), centres it and zooms on it', f is not None and f[0] == 'D' and abs(f[1] - 1100) < 5 and f[2] and f[3] >= 1 and scale() < u0 and pg.locator('[data-adm-chip="D"]').get_attribute('aria-pressed') == 'true', (f, scale()))
    pg.click('[data-adm-chip=""]'); pg.wait_for_timeout(300)
    f = big.evaluate("e => { const p = e.querySelector('.adm-focus'), b = p && p.getBBox(); return p ? [p.dataset.admFocus, Math.round(Math.hypot(b.width, b.height))] : null; }")
    check('List: "no name" lights up everything mapped without a name: the taxiway (361 m) and the apron lane (600 m), not the lane that has a name', f is not None and f[0] == '' and abs(f[1] - math.hypot(2400, 1100)) < 6, f)
    pg.click('[data-adm-chip=""]'); pg.wait_for_timeout(200)
    check('List: touching again lets go', big.locator('.adm-focus').count() == 0)
    note = pg.locator('[data-adm-naming]').inner_text()
    check('Large view says how the taxiways are named in the source, taxilanes counted too', '4 taxiways and taxilanes carry a name. Without a name in OpenStreetMap, drawn without a sign: 0.4 km of taxiway and 0.6 km of apron taxilane.' in note and 'Older copy' not in note, note)
    check('…and that this airport has not been checked against the official taxi chart', pg.locator('[data-adm-fix="no"]').count() == 1 and 'Not yet checked against NAV CANADA’s taxi chart' in note, note)
    calls.clear(); pg.click('[data-adm-refresh]'); pg.wait_for_timeout(1200)
    fresh = [c for c in calls if 'icao=CYUL' in c]
    check('"Refresh from OpenStreetMap" asks the server for a fresh copy of the fuller form', len(fresh) == 1 and 'fresh=' in fresh[0] and 'v=2' in fresh[0] and iso_days_ago(0)[:10] in pg.locator('[data-adm-naming]').inner_text(), fresh)
    pg.keyboard.press('Escape'); time.sleep(.3)
    ctx.close()

    # a restricted runway (CYYC, RWY 11/29 closed to wide wingspans): the pavement kept, amber edges, no stripes
    ctx, pg = page_for(); pg.locator('[data-adm-toggle="CYYC"]').scroll_into_view_if_needed(); pg.click('[data-adm-toggle="CYYC"]'); pg.wait_for_timeout(1500)
    r = pg.evaluate("""() => { const out = document.querySelector('[data-adm="CYYC"] [data-adm-closure="rwy 11/29"]'), inn = out && out.parentNode.querySelector('.adm-x-in'); if (!out || !inn) return null; const a = getComputedStyle(out), b = getComputedStyle(inn), rw = getComputedStyle(document.querySelector('[data-adm="CYYC"] .adm-rwy'));
      return { cls: out.getAttribute('class'), dash: a.strokeDasharray, edge: a.stroke, w: [parseFloat(a.strokeWidth), parseFloat(b.strokeWidth)], inner: b.stroke, runway: rw.stroke, n: document.querySelectorAll('[data-adm="CYYC"] .adm-x-in').length }; }""")
    lst = ' '.join(pg.locator('[data-adm="CYYC"] [data-adm-list]').inner_text().split())
    check('Restricted runway: amber edges along the runway, its pavement kept between them, no stripes; listed as restricted', r is not None and 'restricted' in r['cls'] and r['dash'] == 'none' and r['edge'] == 'rgb(245, 158, 11)' and r['w'][0] > r['w'][1] and r['inner'] == r['runway'] and r['n'] == 1 and 'RWY 11/29 — restricted' in lst, (r, lst[:120]))
    ctx.close()

    # a build-time copy of the earlier form (runways, taxiways, taxilanes, aprons, terminals only): drawn at once, the
    # fuller one asked for behind it; while the server is busy the copy stays and says what it is
    MODE.update(data=OLD, api='fail'); calls.clear()
    ctx, pg = page_for(); pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    pg.click('[data-adm-big]'); pg.wait_for_timeout(400)
    old = pg.locator('.drawer')
    asked = [c for c in calls if 'icao=CYUL' in c]
    check('A copy of the earlier form: drawn the new way, noted as an older copy; the fuller one asked for once (server busy)', old.locator('.adm-rwy').count() == 2 and old.locator('.adm-bound').count() == 0 and set(old.locator('.adm-tlab').evaluate_all('els => els.map(e => e.textContent)')) == {'A', 'B', 'C', 'D'}
          and 'Older copy' in pg.locator('[data-adm-naming]').inner_text() and len(asked) == 1 and 'v=2' in asked[0] and 'fresh=' not in asked[0], (pg.locator('[data-adm-naming]').inner_text(), asked))
    ctx.close()
    MODE.update(api='ok'); calls.clear()
    ctx, pg = page_for(); pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1800)
    pg.click('[data-adm-big]'); pg.wait_for_timeout(400)
    old = pg.locator('.drawer')
    check('…server answering: the fuller diagram takes its place without a reload', old.locator('.adm-bound').count() == 1 and old.locator('.adm-bldg').count() == 1 and 'Older copy' not in pg.locator('[data-adm-naming]').inner_text() and len([c for c in calls if 'icao=CYUL' in c]) == 1, pg.locator('[data-adm-naming]').inner_text())
    ctx.close()
    MODE.update(data=ADM)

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
    check('Map: taxiway names from zoom 12, none touching, the closed one in red', sorted(labs) == ['A', 'B', 'C', 'D'] and pg.locator('.adm-maplab span.closed').count() == 1, labs)
    pg.locator('.leaflet-control-zoom-out').click(); time.sleep(.6); pg.locator('.leaflet-control-zoom-out').click(); time.sleep(.6); pg.locator('.leaflet-control-zoom-out').click(); time.sleep(1)
    check('Map: below zoom 11 the diagrams are hidden and the panel says to zoom in', pg.locator('.adm-maplab').count() == 0 and 'Zoom in' in pg.locator('[data-adm-panel]').inner_text())
    check('Map: …and the runway is drawn again, on the diagram’s geometry', pg.locator('path.rwb-CYUL-06L').count() == 1 and abs((cl_axis(pg, 'CYUL-06L') or 0) - 75.1) < 1.5)
    ctx.close()
    # zoomed in on the map (the aviation base map goes closer than zoom 12): the names become the signs of the diagram
    ctx, pg = page_for('map', base='aviation')
    layer_box(pg, 'adm').check(); pg.wait_for_timeout(2000)
    for _ in range(3): pg.locator('.leaflet-control-zoom-in').click(); pg.wait_for_timeout(700)
    pg.wait_for_timeout(1200)
    signs = pg.locator('.adm-maplab span.sign').all_inner_texts()
    dash = pg.evaluate("() => document.querySelectorAll('.leaflet-overlay-pane canvas').length")
    check('Map zoomed in (zoom 15, aviation base): taxiway names as signs, the closed one in its colour', set(signs) >= {'A', 'B', 'C'} and pg.locator('.adm-maplab span.sign.closed').count() >= 1 and pg.locator('.adm-maplab span:not(.sign):not(.num)').count() == 0, signs)
    pg.screenshot(path='/tmp/shots/adm_map_zoom15.png')
    ctx.close()
    # without the diagram the bundled thresholds are used, as before
    ctx, pg = page_for('map'); pg.wait_for_timeout(1500)
    layer_box(pg, 'runways').check(); pg.wait_for_timeout(800)
    b_off = cl_axis(pg, 'CYUL-06L')
    check('Map without the diagram: bundled runway (not the diagram’s)', b_off is not None and abs(b_off - BUNDLED_06L) < 1.5 and pg.locator('path.rwcl-CYUL-06L.osm').count() == 0, (b_off, BUNDLED_06L))
    ctx.close()

    # the large view on a phone, a tablet upright and lying, a desktop — English and French: nothing past the edges,
    # the whole diagram on the screen with its buttons, the list of taxiways within the drawer
    bad = []
    for (w, h) in [(390, 844), (768, 1024), (1024, 768), (1366, 1024), (1920, 1080)]:
        for lang in ('en', 'fr'):
            ctx, pg = page_for(lang=lang, w=w, h=h); pg.locator('[data-adm-toggle="CYUL"]').scroll_into_view_if_needed(); pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1300)
            pg.click('[data-adm-big]'); pg.wait_for_timeout(500)
            m = pg.evaluate("""() => { const d = document.querySelector('.drawer'), b = d.querySelector('.drawer-b'), s = d.querySelector('.adm-svg').getBoundingClientRect(), f = d.querySelector('.adm-find').getBoundingClientRect(), c = [...d.querySelectorAll('.adm-zb')].map(e => e.getBoundingClientRect()), dr = d.getBoundingClientRect();
              return { side: b.scrollWidth - b.clientWidth, page: document.documentElement.scrollWidth - window.innerWidth, svg: [Math.round(s.left), Math.round(s.top), Math.round(s.width), Math.round(s.height)], below: Math.round(s.bottom - window.innerHeight), find: Math.round(f.right - dr.right), ctl: c.every(r => r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom), signs: d.querySelectorAll('.adm-tlab').length, chips: d.querySelectorAll('[data-adm-chip]').length }; }""")
            if m['side'] > 1 or m['page'] > 1 or m['below'] > 0 or m['svg'][3] < 300 or m['svg'][2] < min(w, 1500) * 0.9 or m['find'] > 0 or not m['ctl'] or m['signs'] < 4 or m['chips'] != 5: bad.append((w, h, lang, m))
            ctx.close()
    check('Large view at 390, 768, 1024, 1366 and 1920 px, English and French: whole diagram on the screen (the window, 1,500 px at most), nothing past the edges', not bad, bad[:2])

    # corrections from the server laid over the extract (1.58)
    MODE['fix'] = FIX
    ctx, pg = page_for()
    pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    card = pg.locator('[data-adm="CYUL"] .adm-svg')
    check('Corrections: the taxiway the source lacks is drawn, the lane that no longer exists is gone', (card.get_attribute('data-adm-twy'), card.get_attribute('data-adm-tl')) == ('7', '1'), (card.get_attribute('data-adm-twy'), card.get_attribute('data-adm-tl')))
    pg.click('[data-adm-big]'); pg.wait_for_timeout(600)
    chips = pg.locator('[data-adm-chip]').evaluate_all('els => els.map(e => e.dataset.admChip)')
    check('Corrections: names as corrected in the list (N added, D1 and E named), nothing left without a name', chips == ['A', 'B', 'C', 'D', 'D1', 'E', 'N'], chips)
    signs = set(pg.locator('.drawer .adm-tlab').evaluate_all('els => els.map(e => e.textContent)'))
    check('Corrections: a sign on each of them, nothing overlapping', signs == {'A', 'B', 'C', 'D', 'D1', 'E', 'N'} and pg.locator('.drawer .adm-svg').evaluate(OVERLAP)[1] == 0, signs)
    pg.click('[data-adm-chip="D1"]'); pg.wait_for_timeout(300)
    f = pg.locator('.drawer .adm-svg').evaluate("e => { const p = e.querySelector('.adm-focus'), b = p && p.getBBox(); return p ? [p.dataset.admFocus, Math.round(b.height)] : null; }")
    check('Corrections: D1 is the south half of D only (500 m of its 1,100 m)', f is not None and f[0] == 'D1' and abs(f[1] - 500) < 5, f)
    note = pg.locator('[data-adm-naming]').inner_text()
    check('Corrections: the note says what was checked, against which chart, and what was changed', pg.locator('[data-adm-fix="yes"]').count() == 1 and 'Checked on 2026-12-01 against NAV CANADA’s taxi chart of 2026-10-29: N added by hand (placed within about 10 m); D1, E named as on the chart; pavement that no longer exists removed.' in note and 'Not yet checked' not in note, note)
    ctx.close()
    ctx, pg = page_for(lang='fr')
    pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500); pg.click('[data-adm-big]'); pg.wait_for_timeout(600)
    note = pg.locator('[data-adm-naming]').inner_text()
    check('Corrections, French: Vérifié le … avec la carte de circulation de NAV CANADA', 'Vérifié le 2026-12-01 avec la carte de circulation de NAV CANADA du 2026-10-29 : ajout à la main de N (à environ 10 m près) ; noms de la carte pour D1, E ; chaussée disparue retirée.' in note, note)
    ctx.close()
    # charts change every 56 days: once the one it was checked against has been replaced, the note says so
    now = time.time(); day = lambda n: time.strftime('%Y-%m-%d', time.gmtime(now - n * 86400))
    for back, lang in ((70, 'en'), (70, 'fr'), (10, 'en')):
        MODE['fix'] = {'CYUL': FIX['CYUL'] | {'chart': day(back)}}
        ctx, pg = page_for(lang=lang)
        pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500); pg.click('[data-adm-big]'); pg.wait_for_timeout(600)
        note = pg.locator('[data-adm-fix="yes"]').inner_text()
        if back == 70 and lang == 'en': check('Corrections: a newer chart in force since the check (56-day cycles) is said, with its first day', f'taxi chart of {day(70)}' in note and f'A newer chart has been in force since {day(14)}: the diagram has not been checked against it.' in note, note)
        elif back == 70: check('…in French too', f'Une carte plus récente est en vigueur depuis le {day(14)} : le schéma n’a pas été vérifié avec celle-ci.' in note, note)
        else: check('…and nothing of the kind while the chart it was checked against is still the current one', f'taxi chart of {day(10)}' in note and 'newer chart' not in note, note)
        ctx.close()
    # the corrections cannot be loaded: the diagram says so (not "not yet checked"), and they are asked for again
    MODE['fix'] = 'fail'
    ctx, pg = page_for()
    pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500); pg.click('[data-adm-big]'); pg.wait_for_timeout(600)
    note = pg.locator('[data-adm-naming]').inner_text()
    check('Corrections out of reach: the note says they could not be loaded and that this is OpenStreetMap as it is', pg.locator('[data-adm-fix="failed"]').count() == 1 and 'could not be loaded just now' in note and 'Not yet checked' not in note and 'Checked on' not in note, note)
    MODE['fix'] = FIX
    pg.click('[data-adm-refresh]'); pg.wait_for_timeout(1800)
    note = pg.locator('[data-adm-naming]').inner_text(); chips = pg.locator('[data-adm-chip]').evaluate_all('els => els.map(e => e.dataset.admChip)')
    check('…and on refresh they are asked for again, without reloading the page: the corrected diagram takes its place', pg.locator('[data-adm-fix="yes"]').count() == 1 and 'Checked on 2026-12-01' in note and chips == ['A', 'B', 'C', 'D', 'D1', 'E', 'N'], (note[-200:], chips))
    ctx.close()
    MODE['fix'] = {}

    # French
    ctx, pg = page_for(lang='fr')
    pg.click('[data-adm-toggle="CYUL"]'); pg.wait_for_timeout(1500)
    t = ' '.join(pg.locator('[data-adm="CYUL"]').inner_text().split())
    check('French: Plan de l’aéroport, TWY B entre TWY A et TWY C', 'PLAN DE L’AÉROPORT' in t.upper() and 'TWY B entre TWY A et TWY C' in t, t[:200])
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
