"""Map base layers and outside viewers: the ForeFlight-style "Aviation" dark base map (Natural Earth vectors) and the
NC-AirSit / SkyVector / FR24 / FltPlan buttons. Live mode with every outside request mocked (no external site is contacted).
Usage: python3 e2e/map_base.py [base_url]"""
import io, json, math, re, sys, time
from PIL import Image
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

FIRS = {'type': 'FeatureCollection', 'features': [
    {'type': 'Feature', 'properties': {'IDENT': 'CZUL', 'NAME': 'MONTREAL FIR', 'TYPE_CODE': 'FIR'}, 'geometry': {'type': 'Polygon', 'coordinates': [[[-79, 44], [-60, 44], [-60, 62], [-79, 62], [-79, 44]]]}},
]}
VIEW = {'lat': 54, 'lon': -92, 'zoom': 4}

def state(**lp):
    base = {'base': 'auto', 'on': {'firFaa': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': VIEW}
    base.update(lp)
    return {'state': {'prefs': {'demo': False, 'lang': 'en', 'theme': 'dark', 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': base}, 'version': 2}

def open_ctx(b, vw=1440, vh=1000, theme='dark', lang='en', **lp):
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    # nothing leaves the machine: tiles, outside sites and live feeds are answered locally
    ctx.route(re.compile(r'https://(tile\.openstreetmap\.org|geo\.weather\.gc\.ca|tiles\.arcgis\.com|mapservices\.weather\.noaa\.gov)/.*'), lambda r: r.fulfill(status=204, body=''))
    ctx.route(re.compile(r'https://(skyvector\.com|www\.flightradar24\.com|www\.fltplan\.com)/.*'), lambda r: r.fulfill(status=200, content_type='text/html', body='<p>outside</p>'))
    ctx.route('https://spaces.navcanada.ca/**', lambda r: r.fulfill(status=200, content_type='text/html', body='<p>NC-SPACES fixture</p>'))
    ctx.route('**/api/airspace?kind=FIR', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'kind': 'FIR', 'data': FIRS})))
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    st = state(**lp)
    st['state']['prefs'].update(theme=theme, lang=lang)
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
    return ctx, page, errs

def lp(page): return page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.layerPrefs")

def pixel_at(page, lat, lon):
    """Screen colour at a lat/lon, from Web Mercator maths relative to the saved map centre/zoom."""
    v = lp(page)['view']
    z = v['zoom']
    def merc(la, lo):
        s = 256 * 2 ** z
        x = (lo + 180) / 360 * s
        y = (1 - math.log(math.tan(math.radians(la)) + 1 / math.cos(math.radians(la))) / math.pi) / 2 * s
        return x, y
    cx, cy = merc(v['lat'], v['lon'])
    px, py = merc(lat, lon)
    box = page.locator('.mapbox').bounding_box()
    sx, sy = box['x'] + box['width'] / 2 + (px - cx), box['y'] + box['height'] / 2 + (py - cy)
    img = Image.open(io.BytesIO(page.screenshot())).convert('RGB')
    from collections import Counter
    return Counter(img.getpixel((int(sx) + dx, int(sy) + dy)) for dx in range(-4, 5) for dy in range(-4, 5)).most_common(1)[0][0]

def close(c1, c2, tol=10): return all(abs(a - b) <= tol for a, b in zip(c1, c2))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx, page, errs = open_ctx(b)
    seg = page.locator('.base-seg [role=radio]')
    check('Base map choice: Auto / Light / Dark / Aviation', seg.all_inner_texts() == ['Auto', 'Light', 'Dark', 'Aviation'], seg.all_inner_texts())
    check('Default: OpenStreetMap tiles, no vector base', page.locator('.leaflet-layer.base-osm').count() == 1 and page.locator('.leaflet-basemap-pane path, .leaflet-basemap-pane canvas').count() == 0)
    flt = page.evaluate("getComputedStyle(document.querySelector('.base-osm')).filter")
    check('Dark theme inverts the OpenStreetMap layer only (weather tiles keep their colours)', 'invert' in flt and page.evaluate("getComputedStyle(document.querySelector('.leaflet-tile-pane')).filter") == 'none', flt)

    page.locator('.base-seg [role=radio]:has-text("Aviation")').click(); time.sleep(1.5)
    check('Aviation: OpenStreetMap removed, one vector canvas under the tiles', page.locator('.base-osm').count() == 0 and page.locator('.leaflet-basemap-pane canvas').count() == 1
          and page.evaluate("getComputedStyle(document.querySelector('.leaflet-basemap-pane')).zIndex") == '150')
    check('…choice remembered', lp(page)['base'] == 'aviation')
    bg = page.evaluate("getComputedStyle(document.querySelector('.mapbox')).backgroundColor")
    check('Water is near-black (#020e15)', bg == 'rgb(2, 14, 21)', bg)
    land = pixel_at(page, 38.6, -101.6)   # western Kansas
    bay = pixel_at(page, 59.5, -86)   # Hudson Bay
    sup = pixel_at(page, 47.7, -87.5) # Lake Superior
    check('Land is ForeFlight navy (#243e54)', close(land, (36, 62, 84)), land)
    check('Hudson Bay and Lake Superior are water', close(bay, (2, 14, 21)) and close(sup, (2, 14, 21)), (bay, sup))
    check('Attribution credits Natural Earth', 'Natural Earth' in page.locator('.leaflet-control-attribution').inner_text())
    check('Note explains the base map', 'Natural Earth' in page.locator('.layerpanel').inner_text())
    stroke = page.evaluate("getComputedStyle(document.querySelector('.leaflet-overlay-pane path.bnd-fir')).stroke")
    check('FIR boundaries drawn light grey on the dark base', stroke == 'rgb(211, 217, 223)', stroke)
    lab = page.evaluate("getComputedStyle(document.querySelector('.fir-edge')).color")
    txt = page.locator('.fir-edge').first.inner_text()
    check('FIR named along its boundary in light text ("MONTREAL (CZUL)")', lab == 'rgb(232, 238, 244)' and txt == 'MONTREAL (CZUL)', (lab, txt))
    t0 = time.time()
    page.locator('.leaflet-control-zoom-in').click(); page.locator('.leaflet-control-zoom-in').click(); time.sleep(0.9)
    check('Zooming stays responsive', time.time() - t0 < 3 and not errs, round(time.time() - t0, 2))
    page.screenshot(path='/tmp/map-aviation.png')

    # NC-AirSit uses a fixed workspace link, with no Vigie or map context.
    v = lp(page)['view']
    page.locator('[data-ext-btn]').click()
    airsit = page.locator('[data-ext=airsit]')
    check('NC-AirSit explains sign-in before leaving the map', 'Sign in through NC-SPACES' in airsit.get_attribute('aria-label'))
    with ctx.expect_page() as popup:
        airsit.click()
    tab = popup.value
    tab.wait_for_load_state()
    check('NC-AirSit gets only its workspace URL, no opener or referrer',
          tab.url == 'https://spaces.navcanada.ca/workspace/airsit' and tab.evaluate("window.opener === null && document.referrer === ''"))
    tab.close()
    check('Vigie map remains open at the same position', page.locator('.mapbox').is_visible() and lp(page)['view'] == v)

    # Position-aware viewers carry the current centre and zoom.
    with ctx.expect_page() as np_:
        page.locator('[data-ext-btn]').click(); page.locator('.map-ext a[data-ext="sv-hi"]').click()
    url = np_.value.url; np_.value.close()
    m = re.match(r'https://skyvector\.com/\?ll=([-\d.]+),([-\d.]+)&chart=(\d+)&zoom=(\d+)', url)
    check('SkyVector Hi opens World Hi (chart 304) at the map centre', m and m.group(3) == '304' and abs(float(m.group(1)) - v['lat']) < 0.01 and abs(float(m.group(2)) - v['lon']) < 0.01, url)
    with ctx.expect_page() as np_:
        page.locator('[data-ext-btn]').click(); page.locator('.map-ext a[data-ext="sv-lo"]').click()
    url = np_.value.url; np_.value.close()
    check('SkyVector Lo opens World Lo (chart 302)', '&chart=302&' in url, url)
    with ctx.expect_page() as np_:
        page.locator('[data-ext-btn]').click(); page.locator('.map-ext a[data-ext="fr24"]').click()
    url = np_.value.url; np_.value.close()
    check('FR24 opens /lat,lon/zoom at the map centre', re.match(rf'https://www\.flightradar24\.com/{round(v["lat"], 2):g},{round(v["lon"], 2):g}/{v["zoom"]}$', url) is not None, url)
    with ctx.expect_page() as np_:
        page.locator('[data-ext-btn]').click(); page.locator('.map-ext a[data-ext="fltplan"]').click()
    url = np_.value.url; np_.value.close()
    check('FltPlan opens the site', url.startswith('https://www.fltplan.com/'), url)
    page.locator('[data-ext-btn]').click(); time.sleep(.2)
    tips = [page.locator(f'.map-ext a[data-ext="{k}"]').get_attribute('title') or '' for k in ['sv-hi', 'fr24', 'fltplan']]
    page.locator('[data-ext-btn]').click()
    check('Tooltips say what each is (not official / Gold / NAV CANADA licence)', 'not official' in tips[0] and 'Gold' in tips[1] and 'NAV CANADA' in tips[2], tips)

    page.reload(wait_until='networkidle'); time.sleep(1.5)
    check('Aviation base kept after reload', page.locator('.leaflet-basemap-pane canvas').count() == 1 and page.locator('.base-osm').count() == 0)
    page.locator('.base-seg [role=radio]:has-text("Dark")').click(); time.sleep(0.8)
    check('Back to Dark: OpenStreetMap returns, vector base hidden', page.locator('.base-osm').count() == 1 and 'map-aviation' not in (page.locator('.mapbox').get_attribute('class') or '')
          and page.evaluate("document.querySelectorAll('.leaflet-basemap-pane path').length") == 0)
    page.locator('.base-seg [role=radio]:has-text("Aviation")').click(); time.sleep(0.8)
    check('…and Aviation again without reloading the data', page.locator('.leaflet-basemap-pane canvas').count() == 1 and page.locator('.base-osm').count() == 0)
    check('No page errors', not errs, errs[:3])
    ctx.close()

    # light theme: the aviation base stays dark; French labels
    ctx, page, errs = open_ctx(b, theme='light', base='aviation', lang='fr')
    land = pixel_at(page, 38.6, -101.6)
    check('Light theme: the aviation base is still navy / black', close(land, (36, 62, 84)), land)
    fr = page.locator('.base-seg').inner_text().replace('\n', ' ')
    check('French labels', 'Clair' in fr and 'Sombre' in fr and 'OUVRIR DANS' in page.locator('.map-ext').inner_text().upper() and 'Suivre' in page.locator('.map-tools').inner_text(), fr)
    page.locator('[data-ext-btn]').click()
    check('French NC-AirSit sign-in hint', 'Connectez-vous sur NC-SPACES' in page.locator('[data-ext=airsit]').get_attribute('title'))
    check('No page errors (light / French)', not errs, errs[:3])
    ctx.close()

    # phone: the button bar stays inside the map
    ctx, page, errs = open_ctx(b, vw=390, vh=844, base='aviation', lang='fr')
    check('Phone: the layer panel starts closed', page.locator('.layerpanel').count() == 0)
    bar, mapb = page.locator('.map-tools').bounding_box(), page.locator('.mapbox').bounding_box()
    check('Phone: the map tools fit inside the map', bar and mapb and bar['x'] + bar['width'] <= mapb['x'] + mapb['width'] + 1, (bar, mapb))
    page.locator('[data-ext-btn]').click()
    link = page.locator('[data-ext=airsit]').bounding_box()
    check('Phone: NC-AirSit fits inside the map', link and mapb['x'] <= link['x'] and link['x'] + link['width'] <= mapb['x'] + mapb['width'] + 1)
    page.locator('[data-ext-btn]').click()
    page.locator('[data-layers-btn]').click(); time.sleep(0.4)
    lpb = page.locator('.layerpanel').bounding_box()
    check('Phone: the layer panel opens inside the map', lpb and lpb['x'] >= mapb['x'] and lpb['x'] + lpb['width'] <= mapb['x'] + mapb['width'] + 1, (lpb, mapb))
    check('No page errors (phone)', not errs, errs[:3])
    ctx.close()
    b.close()

print(f"\n{sum(ok for _, ok in res)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
