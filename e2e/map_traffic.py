"""Map: live traffic layer. Demo mode draws invented aircraft (callsigns DEMO…); live mode is checked with the
server answer mocked in the browser (never the real adsb.lol). Usage: python3 e2e/map_traffic.py [base_url]"""
import json, os, shutil, sys, time
from datetime import datetime, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
from layers_helper import layer_box

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

LIVE = {'configured': True, 'fetchedAt': '2026-12-04T01:19:55Z', 'area': {'lat': 43.75, 'lon': -79.5, 'r': 175}, 'total': 3, 'quotaLeft': 812, 'source': 'adsb.lol',
        'ac': [{'h': 'aaaaa1', 'c': 'TEST01', 'r': 'C-TEST', 't': 'B38M', 'a': 34000, 'gs': 450, 'trk': 270, 'vr': 0, 'sq': '2345', 'em': None, 'lat': 43.8, 'lon': -79.4, 'age': 1, 'src': 'adsb_icao'},
               {'h': 'aaaaa2', 'c': 'TEST02', 'r': None, 't': 'DH8D', 'a': 7000, 'gs': 210, 'trk': 60, 'vr': -800, 'sq': '4321', 'em': None, 'lat': 43.6, 'lon': -79.8, 'age': 4, 'src': 'mlat'},
               {'h': 'aaaaa3', 'c': 'TEST03', 'r': None, 't': None, 'a': 'gnd', 'gs': 5, 'trk': 150, 'vr': None, 'sq': None, 'em': None, 'lat': 43.68, 'lon': -79.62, 'age': 2, 'src': 'adsb_icao'}]}

FR24_ANS = {'configured': True, 'found': True, 'cached': False, 'credits': 8, 'fetchedAt': '2026-12-04T01:20:05Z', 'error': None,
            'flight': {'flight': 'TS123', 'callsign': 'TEST01', 'type': 'B38M', 'reg': 'C-TEST', 'orig': 'CYYZ', 'dest': 'CYVR', 'eta': '2026-12-04T05:45:00Z', 'painted': 'TST', 'operating': 'TST', 'at': '2026-12-04T01:20:00Z'}}

FR24_DEP = {'configured': True, 'ap': 'CYYZ', 'dir': 'out', 'ac': [{'h': 'aaaaa2', 'c': 'TEST02'}], 'fetchedAt': '2026-12-04T01:20:00Z', 'credits': 6, 'cached': False, 'capped': False, 'limit': 50, 'error': None}

# a whole (invented) FAA AADC answer for CYYZ: the app's Demand/GDP code reads it too
FAA_CYYZ = {'icao': 'CYYZ', 'updated': '040118', 'control': None, 'defaultAar': None, 'rates': [], 'totalFlights': 1, 'cancelled': 0, 'fixes': [],
            'buckets': [{'start': '2026-12-04T01:45:00Z', 'status': {'arrived': 0, 'active': 1, 'edct': 0, 'pastDept': 0, 'departing': 0, 'irregular': 0}, 'raw': {'Flight Active': 1}, 'total': 1, 'fix': {}, 'center': {},
                         'flights': [{'acid': 'TEST01', 'type': 'B38M', 'origin': 'KORD', 'airline': 'TST', 'center': 'ZOB', 'etd': 'A00/0030', 'eta': 'E/0150', 'etdIso': '2026-12-04T00:30:00Z', 'etaIso': '2026-12-04T01:50:00Z'}]}]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH') or shutil.which('google-chrome') or shutil.which('chromium'), args=['--no-sandbox'])
    errs = []

    def new_page(on, demo=True, lang='en', traffic=None, answer=None, zoom=8, hits=None, frozen=True, fr24=None, dem_hits=None, clock=None, tr_hits=None, tr_answer=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.fulfill(status=204, body=''))
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        if clock: page.clock.install(time=clock)  # controlled clock: refreshes on demand (trails)
        elif frozen: page.clock.set_fixed_time('2026-12-04T01:20:00Z')  # a frozen clock also stops Leaflet's pan animation
        def other_api(route):
            # Unrelated app feeds stay local too; narrower routes below provide
            # the traffic/flow fixtures this suite actually verifies.
            parsed = urlparse(route.request.url)
            ids = parse_qs(parsed.query).get('ids', [''])[0].split(',')
            if parsed.path in ('/api/wx', '/api/atis'):
                body = {'stations': {}, 'sources': []}
            elif parsed.path == '/api/notam':
                body = {'perSite': {i: {'ok': True} for i in ids}, 'rsc': {}, 'notams': [], 'removed': {'expired': [], 'cancelled': [], 'replaced': []}}
            else:
                body = {'ok': True, 'version': 'traffic-regression', 'sources': []}
            route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
        page.route('**/api/**', other_api)
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        def tf(route):
            if hits is not None: hits.append(route.request.url)
            body = answer if answer is not None else LIVE
            # Non-frozen pages exercise panning against the real clock. Their
            # positions must be current, rather than an expired December fixture.
            if not frozen and not clock and body.get('fetchedAt'):
                body = {**body, 'fetchedAt': datetime.now(timezone.utc).isoformat()}
            route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
        page.route('**/api/tracks?what=traffic**', tf)
        def fr(route):
            if fr24 is not None: fr24.append(route.request.url)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(FR24_ANS))
        page.route('**/api/tracks?what=fr24&**', fr)
        def frap(route):
            if fr24 is not None: fr24.append(route.request.url)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(FR24_DEP))
        page.route('**/api/tracks?what=fr24ap**', frap)
        def trc(route):  # past trails (adsb.lol recent traces) — always mocked, never the real adsb.lol
            hx = parse_qs(urlparse(route.request.url).query).get('hex', [''])[0].split(',')
            if tr_hits is not None: tr_hits.append(hx)
            body = tr_answer(hx) if tr_answer else {'configured': True, 'traces': [], 'none': hx, 'asked': 0, 'skipped': [], 'source': 'test'}
            route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
        page.route('**/api/tracks?what=trace**', trc)
        def dem(route):
            ids = parse_qs(urlparse(route.request.url).query).get('ids', [''])[0]
            if dem_hits is not None: dem_hits.append(ids)
            one = lambda a: {'ok': True, 'covered': True, 'fetchedAt': '2026-12-04T01:19:00Z', 'data': FAA_CYYZ} if a == 'CYYZ' else {'ok': False, 'covered': False, 'error': 'not covered by the FAA AADC'}
            body = {'airports': {a: one(a) for a in ids.split(',')}}
            route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
        page.route('**/api/demand?ids=**', dem)
        lp = {'base': 'aviation', 'on': on, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 43.7, 'lon': -79.6, 'zoom': zoom}, **({'traffic': traffic} if traffic else {})}
        st = {'state': {'prefs': {'demo': demo, 'lang': lang, 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle')
        # A lazy map import can still be pending at networkidle. Let Playwright
        # service its routes while waiting for the feed, including error states.
        if on.get('traffic'):
            if demo:
                page.locator('.ac i[data-ac="DEMO106"]').wait_for(state='attached')
            else:
                page.locator('.tf-status').wait_for(state='attached')
        page.wait_for_timeout(1800)
        return ctx, page

    def tip(page, sel):
        page.locator(sel).first.dispatch_event('mouseover'); time.sleep(.3)
        t = page.locator('.leaflet-tooltip').last.inner_text() if page.locator('.leaflet-tooltip').count() else ''
        page.locator(sel).first.dispatch_event('mouseout'); return t
    ids = lambda page: sorted(x.get_attribute('data-ac') for x in page.locator('.ac i[data-ac]').all())
    lp = lambda page: json.loads(page.evaluate("localStorage.getItem('vigie.v1')"))['state']['layerPrefs']

    # ---------------------------------------------------------------- demo aircraft
    ctx, page = new_page({'traffic': True})
    a = ids(page)
    check('Demo: invented aircraft only (DEMO callsigns), airborne ones shown, ground hidden by default', len(a) == 10 and all(x.startswith('DEMO') for x in a) and 'DEMO301' not in a, a)
    check('Panel says demo, counts shown/received, names the source and its limits',
          'Demo aircraft (invented' in page.locator('.tf-panel').inner_text() and '10 aircraft shown (12 received)' in page.locator('.tf-panel').inner_text() and 'Not ATC surveillance' in page.locator('.tf-panel').inner_text())
    check('Map credits adsb.lol (ODbL)', 'adsb.lol' in page.locator('.leaflet-control-attribution').inner_text() and 'ODbL' in page.locator('.leaflet-control-attribution').inner_text())
    # This CYUL aircraft is outside the Toronto map. Its label is formatted but not displayed.
    lbl = page.locator('.ac:has(i[data-ac="DEMO203"]) .ac-l')
    check('Off-screen label retains callsign and altitude in hundreds (FL330 → 330)',
          lbl.is_hidden() and lbl.text_content() == 'DEMO203 330', lbl.text_content())
    lbl = page.locator('.ac:has(i[data-ac="DEMO104"]) .ac-l').inner_text()
    check('A departure of the chosen airport (CYYZ, invented) gets ↑ in its label; an arrival ↓', lbl == 'DEMO104 350 ↑' and page.locator('.ac:has(i[data-ac="DEMO101"]) .ac-l').inner_text().endswith('↓'), lbl)
    check('Colours: arrivals amber, departures blue, others grey (classes and data-role)',
          page.locator('.ac.ac-arr i[data-role="arr"]').count() == 3 and page.locator('.ac.ac-dep i[data-role="dep"]').count() == 2 and page.locator('.ac.ac-oth').count() == 4 and page.locator('.ac.ac-em.ac-oth').count() == 0,
          (page.locator('.ac.ac-arr').count(), page.locator('.ac.ac-dep').count(), page.locator('.ac.ac-oth').count()))
    fills = page.evaluate("""['DEMO101','DEMO104','DEMO203','DEMO106'].map(c => getComputedStyle(document.querySelector(`i[data-ac="${c}"] path`)).fill)""")
    check('Fill colours as drawn: amber #f59e0b, blue #48bfff, grey #94a3b8; the emergency stays red', fills == ['rgb(245, 158, 11)', 'rgb(72, 191, 255)', 'rgb(148, 163, 184)', 'rgb(220, 38, 38)'], fills)
    # Measure the SVG itself, since the parent rotates each aircraft to its own heading.
    sizes = page.locator('.ac-arr svg, .ac-dep svg').evaluate_all("""els => els.map(el => {
      const style = getComputedStyle(el), scale = new DOMMatrix(style.transform);
      return [parseFloat(style.width) * scale.a, parseFloat(style.height) * scale.d];
    })""")
    check('Amber arrivals and blue departures share the larger 24 px symbol', sizes == [[24, 24]] * 5, sizes)
    key = page.locator('[data-role-key]').inner_text() if page.locator('[data-role-key]').count() else ''
    check('Legend switches to Arrival ↓ / Departure ↑ / Other / emergency squawk', all(w in key for w in ['Arrival ↓', 'Confirmed departure ↑', 'Other / unknown', 'emergency squawk']), key)
    dep_key = page.locator('[data-role-key] span').filter(has_text='Departure ↑').locator('i')
    check('Departure legend matches the blue aircraft', dep_key.evaluate('el => getComputedStyle(el).backgroundColor') == fills[1])
    check('Altitude bands as classes (below 10,000 ft / to FL240 / FL250 and above)',
          page.locator('.ac.ac-low').count() >= 3 and page.locator('.ac.ac-mid').count() >= 3 and page.locator('.ac.ac-high').count() >= 3)
    em = page.locator('.ac.ac-em')
    check('Emergency squawk drawn in red with its ring, above the others', em.count() == 1 and em.locator('i[data-ac="DEMO106"]').count() == 1)
    rot = page.locator('i[data-ac="DEMO101"]').get_attribute('style')
    check('Icon turned to the track', 'rotate(' in rot, rot)
    tt = tip(page, 'i[data-ac="DEMO106"]')
    check('Hover: callsign, type, FL, trend, speed, track, squawk, source, age and the emergency in words',
          all(s in tt for s in ['DEMO106', 'A333', 'FL390', '480 kt', 'track', '°T', 'squawk 7700', 'ADS-B', 'position age at last update:', '7700 — emergency']), tt.replace('\n', ' | '))
    page.locator('.tf-panel button:has-text("≥ FL180")').click(); time.sleep(.3)
    hi = ids(page)
    check('≥ FL180: only aircraft at FL180 and above (the emergency always stays)', hi == ['DEMO103', 'DEMO104', 'DEMO106', 'DEMO203', 'DEMO204'], hi)
    page.locator('.tf-panel button:has-text("< FL180")').click(); time.sleep(.3)
    lo = ids(page)
    check('< FL180: only aircraft below FL180, plus the emergency', lo == ['DEMO101', 'DEMO102', 'DEMO105', 'DEMO106', 'DEMO201', 'DEMO202'], lo)
    page.get_by_role('radiogroup', name='Altitude').get_by_role('radio', name='All').click()
    page.locator('.tf-panel .tf-gnd input').check(); time.sleep(.3)
    check('Ground aircraft on request, drawn grey and small', 'DEMO301' in ids(page) and page.locator('.ac.ac-gnd').count() == 2)
    page.locator('.tf-panel button:has-text("60 s")').click(); time.sleep(.2)
    t = lp(page).get('traffic', {})
    check('Choices kept: altitude, ground, refresh', t.get('alt') == 'all' and t.get('ground') is True and t.get('every') == 60, t)
    page.evaluate("document.querySelector('.leaflet-container')._leaflet_map ? 0 : 0")
    page.locator('.leaflet-control-zoom-out').click(); time.sleep(.8)
    check('Labels hidden when zoomed out (below 8)', page.locator('.ac-l').first.is_hidden())
    ctx.close()

    # ---------------------------------------------------------------- live (server answer mocked)
    hits = []
    ctx, page = new_page({'traffic': True}, demo=False, hits=hits, frozen=False)
    a = ids(page)
    check('Live: draws what the server returns (ground hidden), no demo note', a == ['TEST01', 'TEST02'] and 'Demo aircraft' not in page.locator('.tf-panel').inner_text(), a)
    q = parse_qs(urlparse(hits[0]).query) if hits else {}
    check('Asks the server for the map view: centre and radius in NM (no key in the page)', q.get('what') == ['traffic'] and abs(float(q['lat'][0]) - 43.7) < .2 and 25 <= int(q['r'][0]) <= 250, hits[:1])
    check('MLAT position marked (dashed outline class)', page.locator('.ac.ac-mlat i[data-ac="TEST02"]').count() == 1)
    check('Remaining quota shown without assuming a daily reset', '812 requests remaining' in page.locator('.tf-status').inner_text(), page.locator('.tf-status').inner_text())
    n0 = len(hits)
    box = page.locator('.mapbox').bounding_box()
    page.mouse.move(box['x'] + 150, box['y'] + 300); page.mouse.down(); page.mouse.move(box['x'] + 160, box['y'] + 306, steps=3); page.mouse.up(); page.wait_for_timeout(2500)
    check('A small move inside the fetched area does not ask again', len(hits) == n0, len(hits) - n0)
    x0, y0 = box['x'] + box['width'] * .12, box['y'] + box['height'] * .3  # left side: the layer panel sits on the right
    page.mouse.move(x0, y0); page.mouse.down(); page.mouse.move(x0 + box['width'] * .4, y0 + box['height'] * .45, steps=10); page.mouse.up()
    for _ in range(40):  # pan animation, then the 1.2 s move debounce
        if len(hits) > n0: break
        page.wait_for_timeout(200)  # not time.sleep: the mocked route only runs while Playwright is pumping
    q2 = parse_qs(urlparse(hits[-1]).query) if len(hits) > n0 else {}
    check('A move out of the fetched area asks again, for the new centre', len(hits) > n0 and abs(float(q2['lon'][0]) - (-79.6)) > .5, hits[n0:])
    ctx.close()

    # ---------------------------------------------------------------- click an aircraft: card, Flightradar24 on request (mocked)
    fr = []
    ctx, page = new_page({'traffic': True}, demo=False, fr24=fr)
    check('Panel says an aircraft can be clicked for Flightradar24 details (paid, on request)', 'Flightradar24 can add' in page.locator('.tf-panel').inner_text())
    page.locator('.ac i[data-ac="TEST01"]').click(); time.sleep(.5)
    card = page.locator('.fr24-card').inner_text() if page.locator('.fr24-card').count() else ''
    check('Click: card with callsign, type, registration and level; nothing asked yet', 'TEST01' in card and 'B38M' in card and 'C-TEST' in card and 'FL340' in card and fr == [], (card, fr))
    check('Button names Flightradar24 and its cost (8 credits; 1 if not found)', '8 credits' in page.locator('.fr24-card button').inner_text() and '1 if not' in card, card)
    page.locator('.fr24-card button[data-fr24]').click(); time.sleep(.6)
    card = page.locator('.fr24-card').inner_text()
    q = parse_qs(urlparse(fr[0]).query) if fr else {}
    check('Asks the server once, by callsign (no key in the page)', len(fr) == 1 and q.get('cs') == ['TEST01'], fr)
    check('Shows flight, route, ETA, airline and what it cost', 'TS123' in card and 'CYYZ → CYVR' in card and 'ETA 0545Z' in card and 'Airline TST' in card and '8 credits' in card, card)
    page.keyboard.press('Escape'); page.locator('.leaflet-popup-close-button').first.click() if page.locator('.leaflet-popup-close-button').count() else None; time.sleep(.3)
    page.locator('.ac i[data-ac="TEST01"]').click(); time.sleep(.5)
    card = page.locator('.fr24-card').inner_text()
    check('Same aircraft again: answer kept, no second request, "no credit"', len(fr) == 1 and 'CYYZ → CYVR' in card and 'no credit' in card and page.locator('.fr24-card button').count() == 0, card)
    page.locator('.ac i[data-ac="TEST02"]').click(); time.sleep(.5)
    check('Another aircraft (no registration): its own card, nothing asked until the button', 'TEST02' in page.locator('.fr24-card').inner_text() and len(fr) == 1)
    page.screenshot(path='/tmp/fr24-card.png')
    ctx.close()
    ctx, page = new_page({'traffic': True}, fr24=fr)
    page.locator('.ac i[data-ac="DEMO101"]').click(); time.sleep(.5)
    card = page.locator('.fr24-card').inner_text()
    check('Demo aircraft: card says Flightradar24 is not asked, no button, no request', 'not asked' in card and page.locator('.fr24-card button').count() == 0 and len(fr) == 1, card)
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, lang='fr', fr24=fr)
    page.locator('.ac i[data-ac="TEST01"]').click(); time.sleep(.5)
    check('French card: Vol, origine et destination — Flightradar24 (8 crédits)', 'Vol, origine et destination — Flightradar24 (8 crédits)' in page.locator('.fr24-card button').inner_text())
    ctx.close()

    # ---------------------------------------------------------------- arrivals / departures of one airport (1.25)
    fr = []
    ctx, page = new_page({'traffic': True}, demo=False, fr24=fr, traffic={'flow': 'arr', 'ap': 'CYYZ'})
    st = page.locator('[data-flow-st]').inner_text()
    check('Arrivals CYYZ: only the aircraft on the FAA arrival list (by callsign), free', ids(page) == ['TEST01'] and '1 on the map' in st and 'FAA arrival list' in st and 'free' in st and fr == [], (ids(page), st))
    page.locator('.ac i[data-ac="TEST01"]').click(); page.wait_for_timeout(400)
    check('Its card says it is arriving CYYZ from KORD (FAA list)', 'Arriving CYYZ from KORD (FAA arrival list)' in page.locator('.fr24-card').inner_text())
    page.locator('.leaflet-popup-close-button').first.click(); page.wait_for_timeout(200)
    page.locator('[data-flow-ap]').select_option('CYQM'); page.wait_for_timeout(800)
    st = page.locator('[data-flow-st]').inner_text()
    check('An airport the FAA list does not cover: says so, offers Flightradar24 arrivals on request, draws nothing', 'does not cover CYQM' in st and page.locator('[data-flow-fr24]').count() == 1 and 'arrivals to CYQM' in page.locator('[data-flow-fr24]').inner_text() and ids(page) == [], st)
    page.locator('[data-flow-ap]').select_option('CYYZ'); page.wait_for_timeout(500)
    page.locator('.tf-flow button:has-text("Departures")').click(); page.wait_for_timeout(500)
    btn = page.locator('[data-flow-fr24]').inner_text()
    check('Departures: nothing drawn and nothing asked until the button, which names its maximum cost', ids(page) == [] and fr == [] and 'Find departures from CYYZ' in btn and '300 credits' in btn, (ids(page), btn))
    page.locator('[data-flow-fr24]').click(); page.wait_for_timeout(800)
    q = parse_qs(urlparse(fr[0]).query) if fr else {}
    st = page.locator('[data-flow-st]').inner_text()
    check('Pressed: one request, outbound CYYZ, a box around it (no key in the page)', len(fr) == 1 and q.get('dir') == ['out'] and q.get('ap') == ['CYYZ'] and len(q.get('b', [''])[0].split(',')) == 4, fr)
    check('Departures drawn from the live feed (matched by hex), with the count and the credits spent', ids(page) == ['TEST02'] and '1 departures' in st and '6 credits' in st, (ids(page), st))
    page.locator('.ac i[data-ac="TEST02"]').click(); page.wait_for_timeout(400)
    check('Its card says it departed CYYZ (Flightradar24)', 'Departed CYYZ (Flightradar24)' in page.locator('.fr24-card').inner_text())
    page.locator('.leaflet-popup-close-button').first.click(); page.wait_for_timeout(200)
    page.locator('.tf-flow button:has-text("All")').first.click(); page.wait_for_timeout(400)
    check('All: every airborne aircraft again', ids(page) == ['TEST01', 'TEST02'], ids(page))
    page.reload(wait_until='networkidle'); page.wait_for_timeout(1500)
    tp = lp(page).get('traffic', {})
    check('Choice of view and airport kept', tp.get('flow') == 'all' and tp.get('ap') == 'CYYZ', tp)
    ctx.close()
    ctx, page = new_page({'traffic': True}, traffic={'flow': 'arr', 'ap': 'CYYZ'})
    page.locator('.ac i[data-ac="DEMO101"]').wait_for(state='attached')
    check('Demo: invented CYYZ arrivals only (and the emergency), no request', ids(page) == ['DEMO101', 'DEMO103', 'DEMO105', 'DEMO106'] and 'invented arrivals' in page.locator('[data-flow-st]').inner_text(), ids(page))
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, lang='fr', traffic={'flow': 'dep', 'ap': 'CYYZ'})
    check('French: Départs, Trouver les départs de CYYZ — Flightradar24 (jusqu’à 300 crédits)', 'Départs' in page.locator('.tf-flow').inner_text() and 'Trouver les départs de CYYZ — Flightradar24 (jusqu’à 300 crédits)' in page.locator('[data-flow-fr24]').inner_text())
    ctx.close()

    # ---------------------------------------------------------------- 1.46: arrivals + departures together, coloured; all monitored
    fr, dh = [], []
    ctx, page = new_page({'traffic': True}, demo=False, fr24=fr, dem_hits=dh, traffic={'flow': 'all', 'ap': 'CYYZ', 'ground': True})
    role = lambda c: page.locator(f'.ac i[data-ac="{c}"]').get_attribute('data-role')
    cls = lambda c: page.locator(f'.ac:has(i[data-ac="{c}"])').get_attribute('class')
    check('All, live: the FAA arrival is amber with ↓; the others grey (departures not asked yet), nothing paid',
          role('TEST01') == 'arr' and 'ac-arr' in cls('TEST01') and 'ac-oth' in cls('TEST02') and 'ac-oth' in cls('TEST03') and fr == [] and page.locator('.ac:has(i[data-ac="TEST01"]) .ac-l').inner_text().endswith('↓'), (cls('TEST01'), cls('TEST02')))
    page.locator('.tf-flow button:has-text("Arr + Dep")').click(); page.wait_for_timeout(400)
    st = page.locator('[data-flow-st]').inner_text()
    check('Arr + Dep: both status lines (arrivals from the FAA list; departures on request) and only the arrival drawn so far',
          page.locator('[data-flow-arr]').count() == 1 and page.locator('[data-flow-dep]').count() == 1 and 'FAA arrival list' in st and '0 probable' in st and ids(page) == ['TEST01'], (st, ids(page)))
    page.locator('[data-flow-fr24="out"]').click(); page.wait_for_timeout(800)
    check('After the departures query: arrival amber ↓ and departure blue ↑ together; the unknown ground aircraft hidden',
          ids(page) == ['TEST01', 'TEST02'] and role('TEST02') == 'dep' and 'ac-dep' in cls('TEST02') and page.locator('.ac:has(i[data-ac="TEST02"]) .ac-l').inner_text().endswith('↑') and len(fr) == 1, (ids(page), fr))
    st = page.locator('[data-flow-st]').inner_text()
    check('Counts per role on the map, and the credits spent', '1 on the map · FAA arrival list' in st and '1 departures' in st and '6 credits' in st, st)
    n_dem = len(dh)
    page.locator('[data-flow-ap]').select_option('*'); page.wait_for_timeout(900)
    st = page.locator('[data-flow-st]').inner_text()
    check('All monitored airports: arrivals merged from the FAA list Vigie already loads (no extra request), the airports not covered named',
          len(dh) == n_dem and ',' in (dh[-1] if dh else '') and 'not on the FAA list' in st and 'CYQM' in st and '1 on the map' in st, (len(dh) - n_dem, st))
    check('All monitored: departures one airport at a time — no Flightradar24 button, the departures already fetched kept (no new request)',
          page.locator('[data-flow-fr24]').count() == 0 and 'already fetched for CYYZ' in st and 'one airport at a time' in st and 'TEST02' in ids(page) and len(fr) == 1, (st, ids(page), len(fr)))
    page.reload(wait_until='networkidle'); page.wait_for_timeout(1500)
    tp = lp(page).get('traffic', {})
    check('Choices kept: Arr + Dep, all monitored', tp.get('flow') == 'both' and tp.get('ap') == '*', tp)
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, lang='fr', traffic={'flow': 'both', 'ap': '*'})
    txt = page.locator('.tf-flow').inner_text()
    check('French: Arr. + Dép., Tous les aéroports suivis, sources confirmées', 'Arr. + Dép.' in txt and 'Tous les aéroports suivis' in page.locator('[data-flow-ap]').inner_text() and 'Bleu clair' in txt, txt[:200])
    ctx.close()

    # ---------------------------------------------------------------- 1.46: history trails, built from the refreshes since the map opened
    TRAIL_JS = """() => { const want = {arr: [245,158,11], dep: [72,191,255]}; const n = {arr: 0, dep: 0, canvases: 0};
      for (const c of document.querySelectorAll('.leaflet-overlay-pane canvas')) { n.canvases++;
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        for (let i = 0; i < d.length; i += 4) { if (d[i+3] < 20) continue;
          for (const k of ['arr','dep']) { const w = want[k]; if (Math.abs(d[i]-w[0]) < 14 && Math.abs(d[i+1]-w[1]) < 14 && Math.abs(d[i+2]-w[2]) < 14) n[k]++; } } }
      return n; }"""
    trh = []
    ctx, page = new_page({'traffic': True}, clock='2026-12-04T01:20:00Z', traffic={'every': 30}, tr_hits=trh)
    page.locator('[data-trail-note]').wait_for(state='attached')
    page.locator('.ac i[data-ac="DEMO104"]').wait_for(state='attached')
    t0 = page.evaluate(TRAIL_JS)
    note = page.locator('[data-trail-note]').inner_text() if page.locator('[data-trail-note]').count() else ''
    check('Demo: trail 5 min by default, said to be invented', 'Last 5 min' in note and 'invented past' in note, note)
    check('Demo: trails already there when the map opens (amber arrivals, blue departures), nothing asked', t0['arr'] > 40 and t0['dep'] > 40 and trh == [], (t0, trh))
    page.screenshot(path='/tmp/traffic-trails-open.png')
    # Change maps without reloading aircraft. The legend, plane and existing trail must switch together.
    for base, rgb, rim in [('Light', [0,100,217], 'rgb(255, 255, 255)'), ('Aviation', [72,191,255], 'rgb(5, 25, 47)')]:
        page.locator('.base-seg').get_by_role('radio', name=base, exact=True).click()
        page.wait_for_function("dark => document.querySelector('.mapbox').classList.contains('dark-map') === dark", arg=base == 'Aviation')
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))")
        style = page.locator('.ac-dep svg').first.evaluate("el => [getComputedStyle(el).fill, getComputedStyle(el).stroke]")
        key_color = page.locator('[data-role-key] .ac-dep').evaluate('el => getComputedStyle(el).backgroundColor')
        trail = page.evaluate(TRAIL_JS.replace('[72,191,255]', json.dumps(rgb)))
        check(f'{base} map: contrasting blue departure, edge, legend and trail',
              style == [f'rgb{tuple(rgb)}', rim] and key_color == style[0] and trail['dep'] > 40, (style, key_color, trail))
    for _ in range(3):
        page.clock.fast_forward(31_000); page.wait_for_timeout(700)
    t1 = page.evaluate(TRAIL_JS)
    check('After three refreshes: the trails keep growing with the aircraft', t1['arr'] > 40 and t1['dep'] > 40, t1)
    page.screenshot(path='/tmp/traffic-trails.png')
    page.get_by_role('radiogroup', name='History trail').get_by_role('radio', name='Off').click(); page.wait_for_timeout(500)
    t2 = page.evaluate(TRAIL_JS)
    check('Trail Off: none drawn', t2['arr'] == 0 and t2['dep'] == 0 and page.locator('[data-trail-note]').count() == 0, t2)
    page.get_by_role('radiogroup', name='History trail').get_by_role('radio', name='10 min').click(); page.wait_for_timeout(500)
    t3 = page.evaluate(TRAIL_JS)
    check('Back to 10 min: the positions already seen are drawn again at once (kept 10 min)', t3['arr'] > 40 and t3['dep'] > 40 and lp(page).get('traffic', {}).get('trail') == 10, (t3, lp(page).get('traffic')))
    layer_box(page, 'traffic').uncheck(); page.wait_for_timeout(300); layer_box(page, 'traffic').check(); page.wait_for_timeout(900)
    t4 = page.evaluate(TRAIL_JS)
    check('Layer off then on (demo): the invented past is drawn again at once', t4['arr'] > 40 and t4['dep'] > 40, t4)
    ctx.close()

    # live: past trails of the coloured aircraft from adsb.lol recent traces (server answer mocked)
    T_END = 1796347190000  # 2026-12-04T01:19:50Z
    def past(h, lat0, lon0, lat1, lon1):
        return {'h': h, 'pts': [[T_END - (13 - i) * 20_000, round(lat0 + (lat1 - lat0) * i / 13, 5), round(lon0 + (lon1 - lon0) * i / 13, 5)] for i in range(14)]}
    def tr_ans(hx):
        known = {'aaaaa1': past('aaaaa1', 43.55, -80.1, 43.8, -79.4), 'aaaaa2': past('aaaaa2', 43.62, -79.62, 43.6, -79.8)}
        return {'configured': True, 'traces': [known[h] for h in hx if h in known], 'none': [h for h in hx if h not in known], 'asked': len(hx), 'skipped': [], 'quotaLeft': 700, 'source': 'test'}
    trh, fr = [], []
    ctx, page = new_page({'traffic': True}, demo=False, fr24=fr, tr_hits=trh, tr_answer=tr_ans, traffic={'flow': 'all', 'ap': 'CYYZ'})
    page.locator('.ac i[data-ac="TEST01"]').wait_for(state='attached')
    page.wait_for_function('() => (' + TRAIL_JS + ')().arr > 40', polling=250, timeout=15000)
    t0 = page.evaluate(TRAIL_JS)
    check('Live: one request at opening, for the coloured aircraft only (the FAA arrival; not the unknown or the ground one)', trh == [['aaaaa1']], trh)
    check('Live: its past trail is there at once, in amber', t0['arr'] > 40 and t0['dep'] == 0, t0)
    pre = page.locator('[data-trail-pre]').inner_text() if page.locator('[data-trail-pre]').count() else ''
    check('Panel: past trails filled in and the adsb.lol requests they cost', 'Past trails filled in for 1 coloured aircraft · 1 adsb.lol requests' in pre, pre)
    note = page.locator('[data-trail-note]').inner_text()
    check('Note says who gets a past trail, its cost and the cap', '1 request each, at most 25 per opening' in note and 'build up' in note, note)
    page.locator('.tf-flow button:has-text("Arr + Dep")').click(); page.wait_for_timeout(300)
    page.locator('[data-flow-fr24="out"]').click(); page.wait_for_timeout(1000)
    t1 = page.evaluate(TRAIL_JS)
    check('Departures found: their past trail is asked once more (only the new one) and drawn in blue', trh == [['aaaaa1'], ['aaaaa2']] and t1['dep'] > 40, (trh, t1))
    page.locator('[data-flow-ap]').select_option('CYQM'); page.wait_for_timeout(600)
    page.locator('[data-flow-ap]').select_option('CYYZ'); page.wait_for_timeout(1200)
    check('Choosing an airport again starts a new opening (asked again; the server shares each trace for 2 min)', len(trh) >= 3 and sorted(trh[2]) == ['aaaaa1', 'aaaaa2'], trh)
    ctx.close()
    trh = []
    ctx, page = new_page({'traffic': True}, demo=False, tr_hits=trh, tr_answer=tr_ans, traffic={'flow': 'all', 'ap': 'CYYZ', 'trail': 0})
    page.wait_for_timeout(800)
    check('Trail Off: no past trail asked', trh == [] and page.locator('[data-trail-pre]').count() == 0, trh)
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, tr_answer=lambda hx: {'configured': True, 'traces': [], 'none': [], 'asked': 0, 'skipped': [], 'retryAt': '2026-12-05T00:00:00Z', 'source': 'test'}, traffic={'flow': 'all', 'ap': 'CYYZ'})
    page.wait_for_timeout(800)
    pre = page.locator('[data-trail-pre]').inner_text() if page.locator('[data-trail-pre]').count() else ''
    check('Quota reached: the panel says no past trails until the reset', 'quota reached: no past trails until 00:00Z' in pre, pre)
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, lang='fr', tr_answer=tr_ans, traffic={'flow': 'all', 'ap': 'CYYZ'})
    page.wait_for_timeout(800)
    pre = page.locator('[data-trail-pre]').inner_text() if page.locator('[data-trail-pre]').count() else ''
    check('French: traces passées ajoutées, requêtes adsb.lol', 'Traces passées ajoutées pour 1 aéronefs en couleur · 1 requêtes adsb.lol' in pre, pre)
    ctx.close()

    ctx, page = new_page({'traffic': True}, demo=False, answer={**LIVE, 'ac': [], 'fetchedAt': None, 'retryAt': '2026-12-05T00:00:00Z'})
    check('Rate limit reached: says so with the next try time, draws nothing', 'rate limit reached' in page.locator('.tf-panel').inner_text() and '00:00Z' in page.locator('.tf-panel').inner_text() and page.locator('.ac i').count() == 0, page.locator('.tf-status').inner_text())
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, answer={**LIVE, 'ac': [], 'configured': False, 'fetchedAt': None, 'error': 'adsb.lol: HTTP 503'})
    check('Source failure: the error in words, no aircraft, and a note when no key is set', 'Traffic refresh unavailable: adsb.lol: HTTP 503' in page.locator('.tf-panel').inner_text() and 'VIGIE_ADSB_KEY' in page.locator('.tf-panel').inner_text() and page.locator('.ac i').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- off, French
    ctx, page = new_page({'traffic': True}, lang='fr')
    txt = page.locator('.tf-panel').inner_text()
    check('French panel', 'aéronefs affichés' in txt and 'Pas une surveillance ATC' in txt and 'Afficher les aéronefs au sol' in txt, txt[:120])
    tt = tip(page, 'i[data-ac="DEMO106"]')
    check('French hover (route, transpondeur, urgence)', 'route' in tt and 'transpondeur 7700' in tt and '7700 — urgence' in tt, tt.replace('\n', ' | '))
    layer_box(page, 'traffic').uncheck(); time.sleep(.5)
    check('Layer off: no aircraft, no credit line', page.locator('.ac i').count() == 0 and 'adsb.lol' not in page.locator('.leaflet-control-attribution').inner_text())
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

ok = sum(1 for _, c in res if c)
print(json.dumps({'pass': ok, 'fail': len(res) - ok}))
sys.exit(0 if ok == len(res) else 1)
