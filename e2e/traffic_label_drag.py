"""Chromium gesture tests. Set WEBKIT_TAPS=1 for iPad WebKit single-tap regression tests."""
import json
import math
import os
import sys
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787').rstrip('/')
VIEW = {'lat': 45.47, 'lon': -73.74, 'zoom': 9}
tracks = [
    {'h': 'abc001', 'c': 'TEST01', 'a': 5000, 'lat': 45.61, 'lon': -73.36, 'gs': 220,
     'trk': 90, 'src': 'adsb_icao', 'age': 1},
    {'h': 'abc002', 'c': 'TEST02', 'a': 5000, 'lat': 45.33, 'lon': -74.12, 'gs': 230,
     'trk': 280, 'src': 'NC-AirSit', 'destination': 'CYUL'},
]


def api(route):
    query = parse_qs(urlparse(route.request.url).query)
    key = query.get('what', [''])[0]
    now = route.request.frame.page.evaluate('Date.now()')
    if key == 'airsit':
        body = {'status': 'ok', 'snapshot': {'observed': now, 'aircraft': [dict(tracks[1], observed=now)]}}
    elif key == 'traffic':
        body = {'configured': True, 'fetchedAt': datetime.fromtimestamp(now / 1000, timezone.utc).isoformat(),
                'area': {k: float(query[k][0]) for k in ('lat', 'lon', 'r')},
                'source': 'adsb.lol', 'ac': [tracks[0]], 'total': 1}
    else:
        body = {'ok': True, 'version': 'test', 'airports': {}, 'stations': {}, 'perSite': {},
                'sources': [], 'notams': [], 'layers': []}
    route.fulfill(json=body)


def centre(element):
    box = element.bounding_box()
    return box['x'] + box['width'] / 2, box['y'] + box['height'] / 2


def position(marker):
    label = marker.locator('.ac-l')
    expect(label).to_be_visible()
    x, y = centre(marker)
    u, v = centre(label)
    line = label.evaluate("el => parseFloat(getComputedStyle(el, '::before').width)")
    return (x, y), (u - x, v - y), line


def touch(session, event, *points):
    session.send('Input.dispatchTouchEvent', {'type': event, 'touchPoints': [
        {'x': x, 'y': y, 'id': i + 1} for i, (x, y) in enumerate(points)]})


def drag(session, start, delta, cancel=False):
    touch(session, 'touchStart', start)
    for i in range(1, 9):
        touch(session, 'touchMove', (start[0] + delta[0] * i / 8, start[1] + delta[1] * i / 8))
    touch(session, 'touchCancel' if cancel else 'touchEnd')


with sync_playwright() as p:
    webkit = os.environ.get('WEBKIT_TAPS') == '1'
    if webkit:
        browser = p.webkit.launch(executable_path=p.webkit.executable_path)
        page = browser.new_page(**p.devices['iPad Pro 11'])
    else:
        browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1024, 'height': 1366}, has_touch=True, is_mobile=True)
        session = page.context.new_cdp_session(page)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.clock.install()
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.abort())
    page.route('**/api/**', api)
    seed = {'version': 2, 'state': {
        'prefs': {'view': 'map', 'selected': 'CYUL', 'lang': 'en', 'sidebar': False, 'demo': False},
        'layerPrefs': {'view': VIEW, 'base': 'aviation', 'panel': False,
                       'on': {'traffic': True, 'airsit': True}, 'traffic': {'trail': 0}}}}
    page.add_init_script("localStorage.setItem('vigie.v1'," + json.dumps(json.dumps(seed)) + ")")
    page.goto(BASE + '/', wait_until='networkidle')
    page.evaluate('document.fonts.ready')
    markers = [page.locator('.ac:not(.ac-airsit)'), page.locator('.ac-airsit')]
    page.locator('[data-tags-edit]').tap()
    page.locator('[data-tags-none]').tap()
    expect(page.locator('.ac-l')).to_have_count(0)
    expect(page.locator('.ac i')).to_have_count(2)
    for marker in markers:
        marker.locator('i').tap()
        expect(marker.locator('.ac-l')).to_be_visible()
    markers[0].locator('i').tap()
    expect(markers[0].locator('.ac-l')).to_have_count(0)
    expect(markers[1].locator('.ac-l')).to_be_visible()
    expect(page.locator('.leaflet-popup')).to_have_count(0)
    page.locator('[data-tags-all]').tap()
    markers[1].locator('i').tap()
    expect(markers[1].locator('.ac-l')).to_have_count(0)
    expect(markers[0].locator('.ac-l')).to_be_visible()
    page.locator('[data-tags-all]').tap()
    page.locator('[data-tags-done]').tap()
    expect(page.locator('.ac-l:visible')).to_have_count(2)
    print('PASS Bulk and individual tag selection on both traffic layers')
    for marker, track in zip(markers, tracks):
        origin = centre(marker)
        marker.locator('i').tap()
        card = page.locator('.leaflet-popup')
        expect(card).to_contain_text(track['c'])
        expect(card.locator('.aircraft-link')).to_have_attribute('href', 'https://globe.adsbexchange.com/?icao=' + track['h'])
        assert math.dist(origin, centre(marker)) < 1, 'Tap shifted map'
        card.locator('.leaflet-popup-close-button').tap()
        expect(card).to_have_count(0)
    assert not errors, errors
    print('PASS A single tap selects the correct aircraft on each layer')
    if webkit:
        browser.close()
        sys.exit(0)

    start = centre(markers[0])
    touch(session, 'touchStart', start)
    touch(session, 'touchCancel')
    expect(page.locator('.leaflet-popup')).to_have_count(0)
    moved = []
    for marker, (dx, dy) in zip(markers, [(90, -110), (-90, 110)]):
        origin, (ox, oy), _ = position(marker)
        drag(session, centre(marker.locator('.ac-l')), (dx, dy))
        icon, offset, line = position(marker)
        assert math.dist(icon, origin) < 1, ('Map moved during drag', origin, icon)
        assert math.dist(offset, (ox + dx, oy + dy)) < 3 and line > 80, ('Drag or leader failed', offset, line)
        expect(page.locator('.ac-tip, .leaflet-popup')).to_have_count(0)
        moved.append((icon, offset))
    print('PASS Finger drags move both labels with leaders without panning or opening details')

    first = markers[0].locator('.ac-l')
    drag(session, centre(first), (-50, 60), cancel=True)
    assert math.dist(position(markers[0])[1], moved[0][1]) < 2
    print('PASS Cancelling a drag restores its previous position')

    point = centre(first)
    page.touchscreen.tap(*point)
    touch(session, 'touchStart', point)
    touch(session, 'touchCancel')
    page.touchscreen.tap(*point)
    assert math.dist(position(markers[0])[1], moved[0][1]) < 2, 'Tap across a cancelled gesture reset the label'
    print('PASS A cancelled gesture breaks the double-tap sequence')

    for track in tracks:
        track.update(a=6000, trk=track['trk'] + 10, lat=track['lat'] + .05, lon=track['lon'] + .04)
    page.clock.fast_forward(15_500)
    expect(markers[1].locator('.ac-l')).to_contain_text('060')
    page.clock.fast_forward(15_500)
    expect(markers[0].locator('.ac-l')).to_contain_text('060')
    for marker, (origin, saved) in zip(markers, moved):
        icon, offset, line = position(marker)
        assert math.dist(icon, origin) > 15 and math.dist(offset, saved) < 2 and line > 80, (origin, saved, icon, offset, line)
    print('PASS Both labels follow their aircraft after position, heading and altitude refresh')

    x, y = centre(page.locator('.mapbox'))
    touch(session, 'touchStart', (x - 70, y), (x + 70, y))
    for d in range(78, 140, 8):
        touch(session, 'touchMove', (x - d, y), (x + d, y))
    touch(session, 'touchEnd')
    page.locator('.mapbox:not(.z-mid)').wait_for(timeout=4000)
    view = page.locator('.mapbox').bounding_box()
    for marker, (_, saved) in zip(markers, moved):
        icon, offset, _ = position(marker)
        label = marker.locator('.ac-l')
        box = label.bounding_box()
        # Leave the layout's three-pixel margin when zoom pushes a label against the edge.
        half = math.ceil(box['width']) / 2
        left = view['x'] + 3 + half
        right = view['x'] + view['width'] - 3 - half
        expected_x = min(right, max(left, icon[0] + saved[0]))
        assert label.get_attribute('data-manual') is not None
        assert math.dist(offset, (expected_x - icon[0], saved[1])) < 2, (icon, offset, saved)
    page.locator('.leaflet-control-zoom-out').click()
    page.locator('.mapbox.z-mid').wait_for(timeout=4000)
    for marker, (_, saved) in zip(markers, moved):
        assert math.dist(position(marker)[1], saved) < 2, 'Zooming back lost the original offset'
    print('PASS Pinch zoom keeps labels on screen and restores their offsets on zoom out')

    a, b = centre(first)
    c, d = centre(markers[1].locator('.ac-l'))
    drag(session, (a,b), (c-a,d-b))
    expect(page.locator('.ac-l:visible')).to_have_count(2)
    assert page.locator('.ac-l').evaluate_all("""els => {
        const [a,b] = els.map(el => el.getBoundingClientRect());
        return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
    }""")
    print('PASS Dropping onto another label keeps both labels readable')

    for marker in markers:
        origin, _, leader = position(marker)
        assert leader > 80, 'Reset affected a different label'
        point = centre(marker.locator('.ac-l'))
        page.touchscreen.tap(*point)
        page.touchscreen.tap(*point)
        icon, offset, line = position(marker)
        assert math.dist(origin, icon) < 1, 'Map zoomed on double-tap'
        assert abs(offset[1]) < 2 and line < 5, ('Double-tap did not reset', offset, line)
    print('PASS Double-tap returns labels to automatic placement')
    origin = centre(markers[0])
    drag(session, centre(page.locator('.mapbox')), (110, 0))
    assert math.dist(origin, centre(markers[0])) > 50, 'Map did not pan on an empty area'
    assert not errors, errors
    print('PASS Map panning still works and no page errors occurred')
    # Check the generated URLs without sending test identifiers to an external service.
    page.context.route('https://globe.adsbexchange.com/**', lambda r: r.fulfill(content_type='text/html', body='Map'))

    def open_exchange(link):
        with page.expect_popup() as popup:
            link.tap()
        tab = popup.value
        tab.wait_for_load_state()
        assert tab.evaluate("window.opener === null && document.referrer === ''")
        url = urlparse(tab.url)
        assert url.scheme == 'https' and url.netloc == 'globe.adsbexchange.com'
        tab.close()
        return parse_qs(url.query)

    page.locator('[data-ext-btn]').tap()
    area = open_exchange(page.locator('[data-ext=adsbx]'))
    assert abs(float(area['lat'][0]) - VIEW['lat']) < .01 and float(area['lon'][0]) < VIEW['lon'] - .1, area
    assert area['zoom'] == [str(VIEW['zoom'])], area
    for marker, track in zip(markers, tracks):
        marker.locator('i').tap()
        assert open_exchange(page.locator('.leaflet-popup a.aircraft-link')) == {'icao': [track['h']]}
        page.locator('.leaflet-popup-close-button').tap()
        expect(page.locator('.leaflet-popup')).to_have_count(0)
    assert not errors, errors
    print('PASS ADS-B Exchange opens the panned area and both aircraft in separate tabs')
    start = centre(markers[0])
    drag(session, start, (-85, 30))
    assert math.dist(start, centre(markers[0])) > 40, 'Pan starting on aircraft was blocked'
    expect(page.locator('.leaflet-popup')).to_have_count(0)
    assert not errors, errors
    print('PASS Panning from an aircraft does not select it')
    browser.close()
