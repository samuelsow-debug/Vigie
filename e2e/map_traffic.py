"""Map: live traffic layer. Demo mode draws invented aircraft (callsigns DEMO…); live mode is checked with the
server answer mocked in the browser (never the real adsb.lol). Usage: python3 e2e/map_traffic.py [base_url]"""
import json, sys, time
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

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

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def new_page(on, demo=True, lang='en', traffic=None, answer=None, zoom=8, hits=None, frozen=True, fr24=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        if frozen: page.clock.set_fixed_time('2026-12-04T01:20:00Z')  # a frozen clock also stops Leaflet's pan animation
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        def tf(route):
            if hits is not None: hits.append(route.request.url)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(answer if answer is not None else LIVE))
        page.route('**/api/tracks?what=traffic**', tf)
        def fr(route):
            if fr24 is not None: fr24.append(route.request.url)
            route.fulfill(status=200, content_type='application/json', body=json.dumps(FR24_ANS))
        page.route('**/api/tracks?what=fr24**', fr)
        lp = {'base': 'aviation', 'on': on, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 43.7, 'lon': -79.6, 'zoom': zoom}, **({'traffic': traffic} if traffic else {})}
        st = {'state': {'prefs': {'demo': demo, 'lang': lang, 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.8)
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
    lbl = page.locator('.ac:has(i[data-ac="DEMO104"]) .ac-l').inner_text()
    check('Label: callsign and altitude in hundreds (FL350 → 350)', lbl == 'DEMO104 350', lbl)
    check('Altitude bands as classes (below 10,000 ft / to FL240 / FL250 and above)',
          page.locator('.ac.ac-low').count() >= 3 and page.locator('.ac.ac-mid').count() >= 3 and page.locator('.ac.ac-high').count() >= 3)
    em = page.locator('.ac.ac-em')
    check('Emergency squawk drawn in red with its ring, above the others', em.count() == 1 and em.locator('i[data-ac="DEMO106"]').count() == 1)
    rot = page.locator('i[data-ac="DEMO101"]').get_attribute('style')
    check('Icon turned to the track', 'rotate(' in rot, rot)
    tt = tip(page, 'i[data-ac="DEMO106"]')
    check('Hover: callsign, type, FL, trend, speed, track, squawk, source, age and the emergency in words',
          all(s in tt for s in ['DEMO106', 'A333', 'FL390', '480 kt', 'track', '°T', 'squawk 7700', 'ADS-B', 's ago', '7700 — emergency']), tt.replace('\n', ' | '))
    page.locator('.tf-panel button:has-text("≥ FL180")').click(); time.sleep(.3)
    hi = ids(page)
    check('≥ FL180: only aircraft at FL180 and above (the emergency always stays)', hi == ['DEMO103', 'DEMO104', 'DEMO106', 'DEMO203', 'DEMO204'], hi)
    page.locator('.tf-panel button:has-text("< FL180")').click(); time.sleep(.3)
    lo = ids(page)
    check('< FL180: only aircraft below FL180, plus the emergency', lo == ['DEMO101', 'DEMO102', 'DEMO105', 'DEMO106', 'DEMO201', 'DEMO202'], lo)
    page.locator('.tf-panel button:has-text("All")').click()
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
    check('Remaining daily quota shown as adsb.lol reports it', '812 requests left today' in page.locator('.tf-status').inner_text(), page.locator('.tf-status').inner_text())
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

    ctx, page = new_page({'traffic': True}, demo=False, answer={**LIVE, 'ac': [], 'fetchedAt': None, 'retryAt': '2026-12-05T00:00:00Z'})
    check('Quota reached: says so with the next try time, draws nothing', 'quota reached' in page.locator('.tf-panel').inner_text() and '00:00Z' in page.locator('.tf-panel').inner_text() and page.locator('.ac i').count() == 0, page.locator('.tf-status').inner_text())
    ctx.close()
    ctx, page = new_page({'traffic': True}, demo=False, answer={**LIVE, 'ac': [], 'configured': False, 'fetchedAt': None, 'error': 'adsb.lol: HTTP 503'})
    check('Source failure: the error in words, no aircraft, and a note when no key is set', 'Traffic unavailable: adsb.lol: HTTP 503' in page.locator('.tf-panel').inner_text() and 'VIGIE_ADSB_KEY' in page.locator('.tf-panel').inner_text() and page.locator('.ac i').count() == 0)
    ctx.close()

    # ---------------------------------------------------------------- off, French
    ctx, page = new_page({'traffic': True}, lang='fr')
    txt = page.locator('.tf-panel').inner_text()
    check('French panel', 'aéronefs affichés' in txt and 'Pas une surveillance ATC' in txt and 'Afficher les aéronefs au sol' in txt, txt[:120])
    tt = tip(page, 'i[data-ac="DEMO106"]')
    check('French hover (route, transpondeur, urgence)', 'route' in tt and 'transpondeur 7700' in tt and '7700 — urgence' in tt, tt.replace('\n', ' | '))
    page.locator('.layerpanel label:has-text("Trafic en direct") input').first.uncheck(); time.sleep(.5)
    check('Layer off: no aircraft, no credit line', page.locator('.ac i').count() == 0 and 'adsb.lol' not in page.locator('.leaflet-control-attribution').inner_text())
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

ok = sum(1 for _, c in res if c)
print(json.dumps({'pass': ok, 'fail': len(res) - ok}))
sys.exit(0 if ok == len(res) else 1)
