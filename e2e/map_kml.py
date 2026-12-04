"""Map import checks: ZIP/KMZ/folder/drop and grouping by FIR (demo data, FIR boundaries mocked).
Usage: python3 e2e/map_kml.py [base_url]"""
import io, json, subprocess, sys, time, zipfile
from playwright.sync_api import sync_playwright
from layers_helper import open_group

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def placemark(name, lon, lat):
    return f'<Placemark><name>{name}</name><Point><coordinates>{lon},{lat}</coordinates></Point></Placemark>'
def kml(body, doc='doc'):
    return f'<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>{doc}</name>{body}</Document></kml>'
def zbytes(files):
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w') as z:
        for n, d in files.items(): z.writestr(n, d)
    return b.getvalue()

# A package as it might be shared: a folder named after a FIR, a mixed file located by position, a nested KMZ, junk.
inner_kmz = zbytes({'doc.kml': kml(placemark('YVR area', -123.18, 49.19)), 'extra.kml': kml(placemark('YUL VOR', -73.74, 45.47))})
package = zbytes({
    'CZYZ/sectors.kml': kml('<Folder><name>Low</name>' + placemark('Sector A', -84.0, 47.0) + placemark('Sector B', -86.0, 48.5) + '</Folder>'),
    'mixed.kml': kml(placemark('Point Montreal', -73.6, 45.5) + placemark('Point Toronto', -79.6, 43.7)),
    'nested/inner.kmz': inner_kmz,
    '__MACOSX/._mixed.kml': 'junk',
    'readme.txt': 'hello',
})
FIRS = {'type': 'FeatureCollection', 'features': [
    {'type': 'Feature', 'properties': {'IDENT': 'CZUL', 'NAME': 'MONTREAL FIR', 'TYPE_CODE': 'FIR'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[-79, 44], [-60, 44], [-60, 62], [-79, 62], [-79, 44]]]}},
    {'type': 'Feature', 'properties': {'IDENT': 'CZYZ', 'NAME': 'TORONTO FIR', 'TYPE_CODE': 'FIR'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[-95, 41], [-79, 41], [-79, 52], [-95, 52], [-95, 41]]]}},
    {'type': 'Feature', 'properties': {'IDENT': 'CZUL', 'NAME': 'MONTREAL CTA', 'TYPE_CODE': 'CTA', 'COUNTRY': 'Canada'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[-78, 45], [-70, 45], [-70, 50], [-78, 50], [-78, 45]]]}},
    {'type': 'Feature', 'properties': {'IDENT': 'KZWY', 'NAME': 'NEW YORK OCEANIC', 'TYPE_CODE': 'OCA', 'COUNTRY': 'United States'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[-70, 30], [-50, 30], [-50, 40], [-70, 40], [-70, 30]]]}},
]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.route('**/api/airspace?kind=FIR', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'kind': 'FIR', 'data': FIRS})))
    st = {'state': {'prefs': {'demo': True, 'lang': 'en', 'view': 'map', 'timeMode': 'utc'}}, 'version': 2}
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)

    open_group(page, 'kml')
    page.locator('.kml-add input[type=file]').first.set_input_files(files=[
        {'name': 'package.zip', 'mimeType': 'application/zip', 'buffer': package},
        {'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'not a map'},
    ]); time.sleep(1.5)
    check('A ZIP with folders, a nested KMZ and junk becomes one map entry', page.locator('.kmlfile').count() == 1 and 'package.zip' in page.locator('.kmlfile').inner_text())
    check('Unusable files are reported, not silently dropped', 'notes.txt' in (page.locator('.note.warn').inner_text() if page.locator('.note.warn').count() else ''))
    groups = {g.get_attribute('data-fir'): g.locator('.fg-h').inner_text() for g in page.locator('.firgroup').all()}
    check('Content grouped by FIR: folder name → CZYZ, position → CZUL / CZYZ, elsewhere → outside', set(groups) == {'CZYZ', 'CZUL', 'OTHER'}, groups)
    check('Counts per FIR: CZYZ 3 (2 by folder name + 1 by position), CZUL 2, outside 1', '3 features' in groups.get('CZYZ', '') and '2 features' in groups.get('CZUL', '') and '1 feature' in groups.get('OTHER', ''), groups)
    drawn0 = page.locator('.leaflet-overlay-pane path.leaflet-interactive').count()
    page.locator('.firgroup[data-fir="CZUL"] .fg-h input[type=checkbox]').check(); time.sleep(.4)
    drawn1 = page.locator('.leaflet-overlay-pane path.leaflet-interactive').count()
    check('Ticking a FIR draws only that FIR’s features', drawn1 - drawn0 == 2, f'{drawn0} → {drawn1}')
    page.locator('.firgroup[data-fir="CZUL"] .fg-h input[type=checkbox]').uncheck(); time.sleep(.3)
    page.locator('.firgroup[data-fir="CZYZ"] .fg-h button').click(); time.sleep(.2)
    page.locator('.firgroup[data-fir="CZYZ"] .fg-file .tn label:has-text("Sector A") input').check(); time.sleep(.3)
    check('Inside a FIR, single features can be ticked', page.locator('.leaflet-overlay-pane path.leaflet-interactive').count() - drawn0 == 1)
    check('Partly ticked FIR shows an indeterminate checkbox', page.evaluate("document.querySelector('.firgroup[data-fir=\"CZYZ\"] .fg-h input').indeterminate"))
    page.locator('.kf-fir select').select_option('CZQX'); time.sleep(.4)
    check('Assigning the file to a FIR by hand moves all its content there (e.g. Gander)', [g.get_attribute('data-fir') for g in page.locator('.firgroup').all()] == ['CZQX'])
    page.locator('.kf-fir select').select_option(''); time.sleep(.3)
    page.locator('.kml-group button:has-text("By file")').click(); time.sleep(.3)
    check('By-file view still shows each document as a folder', page.locator('.kmlfile .tree > li').count() == 4, page.locator('.kmlfile .tree > li').count())
    page.locator('.kml-group button:has-text("By FIR")').click(); time.sleep(.2)
    page.evaluate("""(t) => { const dt = new DataTransfer(); dt.items.add(new File([t], 'CZQM_drop.kml', { type: 'application/vnd.google-earth.kml+xml' }));
      const w = document.querySelector('.mapwrap'); w.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      w.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); }""", kml(placemark('Drop point', -64.7, 46.1)))
    time.sleep(1.2)
    check('Dragging a KML onto the map adds it (name CZQM → Moncton FIR)', page.locator('.kmlfile').count() == 2 and page.locator('.firgroup[data-fir="CZQM"]').count() == 1)
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('Imported files and FIR grouping are kept after reloading', page.locator('.kmlfile').count() == 2 and page.locator('.firgroup').count() >= 3)
    heads = [x.inner_text().strip() for x in page.locator('.fg-h label').all()]
    check('KML groups headed by the FIR code alone', 'CZYZ' in heads and not any('Toronto' in h for h in heads), heads)
    check('No page errors', not errs, errs[:2])
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))

# ---- The map stays where the user leaves it (no jump back to the selected airport)
res2 = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    page = b.new_page(viewport={'width': 1440, 'height': 1000})
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    st = {'state': {'prefs': {'demo': True, 'lang': 'en', 'view': 'map', 'timeMode': 'utc', 'selected': 'CYUL', 'refreshSec': 60}}, 'version': 2}
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
    center = lambda: page.evaluate("(() => { const v = JSON.parse(localStorage.getItem('vigie.v1')).state.layerPrefs.view; return v ? [v.lat, v.lon, v.zoom] : null; })()")
    # pan far away (Vancouver area) with the mouse
    box = page.locator('.mapbox').bounding_box()
    page.mouse.move(box['x'] + 300, box['y'] + 300); page.mouse.down(); page.mouse.move(box['x'] + 650, box['y'] + 320, steps=14); page.mouse.up()
    for _ in range(20):  # wait for the pan (and its inertia) to finish and be saved
        time.sleep(.3); c0 = center()
        if c0: time.sleep(.6); c0 = center(); break
    page.locator('.topbar button:has-text("Refresh")').click(); time.sleep(2.5)  # data refresh must not move the map
    c1 = center()
    check('A data refresh does not move the map back to the selected airport', c0 is not None and c1 == c0, f'{c0} → {c1}')
    page.locator('.scope li:has-text("CYYZ") .sc-code').click(); time.sleep(1.2)
    check('Picking an airport in the side menu does not move the map (unless asked)', center() == c0, center())
    page.locator('.nav button:has-text("Airport weather")').click(); time.sleep(.6)
    page.locator('.nav button:has-text("Map")').click(); time.sleep(1.2)
    check('Leaving and coming back to the map keeps the position', center() == c0)
    page.reload(wait_until='networkidle'); time.sleep(1.5)
    check('The position is kept after reloading', center() == c0)
    page.locator('[data-follow]').click()
    page.locator('.scope li:has-text("CYVR") .sc-code').click(); time.sleep(1.8)
    c2 = center()
    check('With the option on, picking an airport flies to it', c2 is not None and abs(c2[0] - 49.19) < 1.5 and abs(c2[1] + 123.18) < 2.5, c2)
    check('No page errors (position checks)', not errs, errs[:2])
    # FAA FIR layer (live mode, boundaries mocked): Canadian FIRs only, labelled by code alone
    ctx3 = b.new_context(viewport={'width': 1440, 'height': 1000})
    pg = ctx3.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('**/api/airspace?kind=FIR', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'kind': 'FIR', 'data': FIRS})))
    st3 = {'state': {'prefs': {'demo': False, 'lang': 'en', 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': {'base': 'auto', 'on': {'firFaa': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 50, 'lon': -80, 'zoom': 4}}}, 'version': 2}
    pg.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st3))});")
    pg.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
    codes = sorted({x.get_attribute('data-code') for x in pg.locator('.fir-edge').all()})
    texts = {x.inner_text().strip() for x in pg.locator('.fir-edge').all()}
    check('Canadian FIRs named along their boundaries, ForeFlight style (CTA and OCA records not named)', codes == ['CZUL', 'CZYZ'] and texts == {'MONTREAL (CZUL)', 'TORONTO (CZYZ)'}, (codes, sorted(texts)))
    n_paths = pg.evaluate("document.querySelectorAll('.leaflet-overlay-pane path[stroke=\"#0e7490\"]').length")
    check('Canadian CTAs/transition areas left out; other FIR/OCA kept', n_paths == 3, n_paths)
    pg.screenshot(path='/tmp/fir-labels.png')
    ctx3.close()
    # Gander (CZQX): not in the FAA data, added by the server from NAV CANADA's DAH. Same features as the server sends.
    gander = json.loads(subprocess.run(['npx', 'tsx', '-e', "import { ganderFirFeatures } from './shared/ganderFir'; console.log(JSON.stringify(ganderFirFeatures()))"], capture_output=True, text=True, check=True).stdout)
    # (the mock Montreal square would overlap Newfoundland, so it is left out here)
    firs_g = {'type': 'FeatureCollection', 'features': [f for f in FIRS['features'] if f['properties']['IDENT'] != 'CZUL'] + gander}
    ctx4 = b.new_context(viewport={'width': 1440, 'height': 1000})
    pg = ctx4.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('**/api/airspace?kind=FIR', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'kind': 'FIR', 'data': firs_g})))
    pg.route('**/api/airspace?kind=ARTCC', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'kind': 'ARTCC', 'data': {'type': 'FeatureCollection', 'features': []}})))
    st4 = {'state': {'prefs': {'demo': False, 'lang': 'en', 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': {'base': 'aviation', 'on': {'firFaa': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 53, 'lon': -50, 'zoom': 4}}}, 'version': 2}
    pg.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st4))});")
    pg.goto(BASE + '/', wait_until='networkidle'); time.sleep(2.5)
    gx = [x.inner_text().strip() for x in pg.locator('.fir-edge[data-code="CZQX"]').all()]
    check('Atlantic: Gander Oceanic and Gander Domestic drawn and named along their boundaries', {'GANDER OCEANIC (CZQX)', 'GANDER DOMESTIC (CZQX)'} <= set(gx), gx)
    n_g = pg.evaluate("document.querySelectorAll('.leaflet-overlay-pane path.bnd-fir').length")
    check('Gander adds its two areas to the FIR layer (Toronto + New York Oceanic + 2 Gander)', n_g == 4, n_g)
    hidden = pg.evaluate("""() => { const ctl = [...document.querySelectorAll('.timebar, .map-ext, .leaflet-control-zoom')].map(e => e.getBoundingClientRect());
      return [...document.querySelectorAll('.fir-edge')].filter(e => { const r = e.getBoundingClientRect();
        return ctl.some(c => r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top); }).map(e => e.textContent); }""")
    check('No FIR name hidden under the time slider, the outside-viewer bar or the zoom buttons', not hidden, hidden)
    # hover a point on each FIR line and read its tooltip
    pts = pg.evaluate("""() => [...document.querySelectorAll('.leaflet-overlay-pane path.bnd-fir')].map(p => {
      const L = p.getTotalLength(), m = p.getScreenCTM();
      for (const f of [0.31, 0.47, 0.63, 0.12, 0.85]) { const q = p.getPointAtLength(L * f).matrixTransform(m);
        if (q.x > 60 && q.x < innerWidth - 60 && q.y > 140 && q.y < innerHeight - 60) return [q.x, q.y]; }
      return null; })""")
    tips = []
    for xy in [q for q in pts if q]:
        pg.mouse.move(xy[0], xy[1]); time.sleep(.25)
        tt = pg.locator('.leaflet-tooltip')
        if tt.count(): tips.append(tt.first.inner_text().strip())
        pg.mouse.move(5, 500); time.sleep(.15)
    gt = [t for t in tips if 'CZQX' in t]
    check('Gander hover names its source (NAV CANADA DAH), not the FAA', gt and all('NAV CANADA DAH' in t for t in gt), tips)
    pg.screenshot(path='/tmp/gander.png')
    ctx4.close()
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))
