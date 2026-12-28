"""WebKit replay on an isolated origin. Run python e2e/traffic_ipad.py dist
after a build, or give a directory containing the published index and assets.
All HTTP requests are intercepted. No logins, saved sessions or API calls.
"""
import json
import math
import os
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1] if len(sys.argv) > 1 else 'dist').resolve()
ORIGIN = 'https://vigie.test'
# At zoom 3 we can check independent paths across the country in a single canvas.
POINTS = [(49, -123), (53, -114), (50, -97), (44, -79), (46, -73),
          (45, -63), (48, -53), (62, -135), (68, -114), (74, -94), (64, -69)]


def snapshot(step):
    ac = []
    for i, (lat, lon) in enumerate(POINTS):
        ac.append(dict(h=f'{i+1:06x}', c=f'TEST{i}', lat=lat, a=34000, gs=450,
                       lon=lon + step * 7.5 / (60 * math.cos(math.radians(lat))),
                       trk=90, age=0, src='adsb_icao'))
    return dict(ac=ac, configured=True, total=len(ac), source='Fixture',
                area=dict(canada=True, openSky=True, box='41,84,-142,-52', lat=60, lon=-97, r=0),
                fetchedAt=f'2026-12-28T04:0{step}:00.000Z')


def test_map(browser, profile):
    context = browser.new_context(**profile, service_workers='block', reduced_motion='no-preference')
    page = context.new_page()
    pending, requests, errors = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def handle(route):
        url = urlparse(route.request.url)
        if not route.request.url.startswith(ORIGIN + '/'):
            return route.abort()
        if url.path.startswith('/api/'):
            q = parse_qs(url.query)
            if q.get('what') == ['traffic']:
                requests.append(q)
                if len(requests) > 2:
                    pending.append(route)
                    return
                return route.fulfill(json=snapshot(len(requests) - 1))
            return route.fulfill(json=dict(ok=True, sources=[], stations={}, airports={}, layers=[],
                                           perSite={}, rsc={}, notams=[], removed=dict(expired=[], cancelled=[], replaced=[])))
        file = (ROOT / (url.path[1:] or 'index.html')).resolve()
        if not file.is_relative_to(ROOT) or not file.is_file():
            return route.fulfill(status=404, body='')
        return route.fulfill(path=str(file))

    context.route('**/*', handle)
    prefs = dict(demo=False, lang='fr', view='map', refreshSec=0, timeMode='utc')
    layers = dict(base='aviation', on=dict(traffic=True), panel=False, follow=False,
                  traffic=dict(every=30, trail=10), view=dict(lat=57, lon=-96, zoom=3))
    state = dict(state=dict(prefs=prefs, layerPrefs=layers), version=2)
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))})")
    page.clock.install(time='2026-12-28T04:00:00Z')
    page.goto(ORIGIN + '/')
    page.wait_for_selector('.ac-estimated', state='attached', timeout=10000)
    assert requests[0].get('canada') == ['1']
    assert page.locator('.ac').count() == len(POINTS)
    page.clock.fast_forward(12000)
    page.wait_for_function("""() => [...document.querySelectorAll('.ac')].every(el => el.style.translate)""")
    before = page.locator('.ac').evaluate_all('(els) => els.map(el => el.getBoundingClientRect().x)')
    page.clock.fast_forward(30000)
    page.wait_for_function("""xs => [...document.querySelectorAll('.ac')].every(
        (el,i) => el.getBoundingClientRect().x > xs[i] + 0.15)""", arg=before, timeout=5000)
    page.clock.fast_forward(20000)
    page.wait_for_function("""() => document.querySelector('.traffic-summary time')?.textContent.includes('04:01')""")
    # Leaflet paints trails in its canvas, separately from the HTML symbols.
    page.wait_for_function("""() => {
      const c = document.querySelector('.leaflet-overlay-pane canvas');
      if (!c) return false;
      const r = c.getBoundingClientRect(), ratio = c.width/r.width;
      return [...document.querySelectorAll('.ac')].every(el => {
        const b = el.getBoundingClientRect();
        const x = (b.left + b.width/2 - r.left)*ratio, y = (b.top + b.height/2 - r.top)*ratio;
        return c.getContext('2d').getImageData(x-12,y-6,18,12).data.some((v,i)=>i%4===3 && v>0);
      });
    }""", timeout=5000)
    page.get_by_role('button', name='Canada · Retour au trafic local').tap()
    page.wait_for_selector('.tf-map-warning:has-text("Changement de zone")', timeout=4000)
    assert len(pending) == 1 and 'canada' not in requests[-1]
    assert page.locator('.ac').count() == len(POINTS)
    pending[0].fulfill(json={**snapshot(2), 'ac': [], 'total': 0})
    page.wait_for_selector('.ac', state='detached', timeout=4000)
    assert not errors, errors
    print(profile['viewport'], len(POINTS), 'aircraft moved, trails painted, handover and empty response OK')
    context.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.webkit.launch(executable_path=os.environ.get('WEBKIT_PATH'))
        for w, h in [(1032, 1376), (1376, 1032)]:
            device = pw.devices['iPad Pro 11'].copy()
            device.update(viewport=dict(width=w, height=h), screen=dict(width=w, height=h), device_scale_factor=2)
            test_map(browser, device)
        browser.close()
