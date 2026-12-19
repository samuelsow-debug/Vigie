"""Check mixed AirSit and ADS-B label layout with synthetic traffic on a tablet."""
import json
import os
import sys
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787').rstrip('/')
VIEW = {'lat': 45.47, 'lon': -73.74, 'zoom': 9}


def aircraft(i, x, y):
    return {'h': f'{0xabc000 + i:x}', 'c': f'TEST{i:03d}', 'a': 5000 + i * 100,
            'lat': VIEW['lat'] + y, 'lon': VIEW['lon'] + x, 'gs': 220, 'trk': 47 * i % 360,
            'sq': '7700' if i == 4 else None, 'src': 'adsb_icao', 'age': 1}


# Two rows with only ~30 px between centres, plus an isolated aircraft.
tracks = [aircraft(i, (i % 3 - 1) * .085, (i // 3 - .5) * .06) for i in range(6)]
tracks.append(aircraft(6, -.37, .22))


def api(route):
    query = parse_qs(urlparse(route.request.url).query)
    key = query.get('what', [''])[0]
    now = datetime.fromtimestamp(route.request.frame.page.evaluate('Date.now()') / 1000, timezone.utc)
    if key == 'airsit':
        ms = int(now.timestamp() * 1000)
        air = [dict(tracks[i], src='NC-AirSit', observed=ms, destination='CYUL') for i in (1, 3, 5)]
        body = {'status': 'ok', 'snapshot': {'observed': ms, 'aircraft': air}}
    elif key == 'traffic':
        body = {'configured': True, 'fetchedAt': now.isoformat(), 'source': 'adsb.lol',
                'area': {k: float(query[k][0]) for k in ('lat', 'lon', 'r')},
                'ac': tracks, 'total': len(tracks)}
    else:
        body = {'ok': True, 'version': 'test', 'airports': {}, 'stations': {}, 'perSite': {},
                'sources': [], 'notams': [], 'layers': []}
    route.fulfill(json=body)


def check_layout(page, name, crowded=False, spread=False):
    expect(page.locator('.ac')).to_have_count(len(tracks))
    expect(page.locator('.ac-airsit')).to_have_count(3)
    page.evaluate("async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }")
    result = page.locator('.ac').evaluate_all("""markers => {
      const boxes = markers.map(m => m.getBoundingClientRect());
      const visible = [], conflicts = [], displaced = [];
      const view = document.querySelector('.mapbox').getBoundingClientRect();
      const intersects = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      for (const marker of markers) {
        const label = marker.querySelector('.ac-l');
        const rect = label.getBoundingClientRect(), style = getComputedStyle(label);
        if (!rect.width || !rect.height || style.visibility === 'hidden' || style.opacity === '0') continue;
        const text = label.textContent;
        if (style.fontSize !== '14px' || rect.left < view.left || rect.right > view.right ||
            rect.top < view.top || rect.bottom > view.bottom) conflicts.push([text, 'size or clipping']);
        const icon = marker.getBoundingClientRect();
        if (Math.abs(rect.top + rect.height/2 - icon.top - icon.height/2) > 1 ||
            Math.max(rect.left - icon.right, icon.left - rect.right) > 9) {
          displaced.push(text);
          if (!(parseFloat(getComputedStyle(label, '::before').width) > 0)) conflicts.push([text, 'missing line']);
        }
        for (const prev of visible) if (intersects(rect, prev.rect)) conflicts.push([text, prev.text]);
        boxes.forEach((box,i) => {
          if (intersects(rect,box)) conflicts.push([text, markers[i].querySelector('[data-ac]').dataset.ac]);
        });
        visible.push({text, rect});
      }
      return {conflicts, displaced, labels: visible.map(x => x.text)};
    }""")
    assert not result['conflicts'], (name, result['conflicts'])
    if crowded:
        assert 2 <= len(result['labels']) < len(tracks), (name, result)
    if spread:
        assert not result['displaced'], (name, result)
    else:
        assert result['displaced'], (name, result)
    for i in ([4, 6] if crowded else range(len(tracks))):
        expected = f"TEST{i:03d} {50+i:03d}"
        assert any(label.startswith(expected) for label in result['labels']), (name, expected, result)
    print('PASS', name, len(result['labels']), 'labels for', len(tracks), 'aircraft')


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
    page = browser.new_page(viewport={'width': 1152, 'height': 1536}, has_touch=True, is_mobile=True)
    page.clock.install()
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.abort())
    page.route('**/api/**', api)
    seed = {'version': 2, 'state': {
        'prefs': {'view': 'map', 'selected': 'CYUL', 'lang': 'en', 'sidebar': False, 'demo': False},
        'layerPrefs': {'view': VIEW, 'base': 'aviation', 'panel': False,
                       'on': {'traffic': True, 'airsit': True}, 'traffic': {'trail': 0}}}}
    page.add_init_script("localStorage.setItem('vigie.v1'," + json.dumps(json.dumps(seed)) + ")")
    page.goto(BASE + '/', wait_until='networkidle')
    check_layout(page, 'Portrait')
    page.set_viewport_size({'width': 1536, 'height': 1152})
    page.locator('.leaflet-control-zoom-in').click()
    page.locator('.mapbox:not(.z-mid)').wait_for()
    check_layout(page, 'Landscape after zoom')
    original = tracks[:6]
    tracks[:6] = [aircraft(i, (i % 3 - 1) * .019, (i // 3 - .5) * .013) for i in range(6)]
    page.reload(wait_until='networkidle')
    check_layout(page, 'Six symbols less than 15 px apart')
    tracks[:6] = original
    tracks.extend(aircraft(i, .001 * (i % 6), .001 * (i // 6)) for i in range(7, 47))
    page.reload(wait_until='networkidle')
    check_layout(page, 'Crowded centre retains emergency and isolated labels', crowded=True)
    # The next reports move surviving tracks clear. Previously displaced and hidden labels return.
    tracks[:] = [aircraft(i, (i % 5 - 2) * .42, (i // 5 - .5) * .30) for i in range(10)]
    page.clock.fast_forward(31_000)
    check_layout(page, 'After traffic spreads out', spread=True)
    browser.close()
