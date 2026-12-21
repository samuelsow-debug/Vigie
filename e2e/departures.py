"""Local iPad WebKit check using invented flights. No external requests."""
import json
import os
import sys
from datetime import datetime, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

base = sys.argv[1]
flight = dict(h='abc123', c='TST12', lat=45.53, lon=-73.675, trk=43, gs=185,
              vr=1600, a=2350, age=2, src='adsb_icao')
now = datetime.now(timezone.utc).isoformat()
calls = []

def respond(route):
    url = urlparse(route.request.url)
    query = parse_qs(url.query)
    what = query.get('what', [''])[0]
    body = dict(ok=True, airports={}, stations={}, perSite={}, sources=[], layers=[], notams=[],
                rsc={}, removed=dict(expired=[], cancelled=[], replaced=[]))
    if url.path == '/api/tracks':
        calls.append(what)
        if what == 'adsbx':
            assert route.request.method == 'POST'
            assert route.request.headers.get('x-vigie-snapshot') == 'adsbx'
            assert abs(float(query['lat'][0]) - 45.47) < 0.1
            assert abs(float(query['lon'][0]) + 73.74) < 0.1
            body = dict(at=int(datetime.now(timezone.utc).timestamp()*1000), ac=[dict(flight, h='def456', c='ALT34', lat=45.54, lon=-73.665)])
        if what == 'traffic':
            body = dict(configured=True, fetchedAt=now, ac=[flight], total=1, source='adsb.lol',
                        area={k:float(query[k][0]) for k in ('lat','lon','r')})
    elif url.path == '/api/demand' and 'CYYZ' in query.get('ids',[''])[0]:
        flights = [dict(acid='TST12',origin='CYUL')] if confirmed else []
        body = dict(airports=dict(CYYZ=dict(ok=True,covered=True,fetchedAt=now,
                    data=dict(icao='CYYZ',rates=[],fixes=[],totalFlights=len(flights),cancelled=0,buckets=[dict(start=now,status={},raw={},fix={},center={},total=len(flights),flights=flights)]))))
    route.fulfill(json=body)

with sync_playwright() as p:
    # Safari's engine when it is installed; otherwise Chromium with the same iPad profile
    webkit = os.path.exists(p.webkit.executable_path)
    browser = p.webkit.launch() if webkit else p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    print('Engine:', 'WebKit' if webkit else 'Chromium (WebKit not installed)')
    for confirmed, profile in [(False,'iPad Pro 11'),(True,'iPad Pro 11 landscape')]:
        calls.clear()
        page = browser.new_page(**p.devices[profile])
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base+'/') else r.abort())
        page.route('**/api/**', respond)
        state = dict(version=2,state=dict(prefs=dict(view='map',selected='CYUL',lang='en',sidebar=False,demo=False),
                     layerPrefs=dict(view=dict(lat=45.47,lon=-73.74,zoom=9),base='aviation',panel=False,
                                     on=dict(traffic=True),traffic=dict(flow='dep',trail=5))))
        page.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(state))+")")
        page.goto(base+'/',wait_until='networkidle')
        page.locator('.ac-dep.ac .ac-l').first.wait_for(timeout=15000)
        assert not errors, errors
        marker = page.locator('.ac-dep.ac')
        expect(marker.locator('.ac-l')).to_have_text('TST12 024 ↑' + ('' if confirmed else '?'))
        fill = marker.locator('svg').evaluate('el => getComputedStyle(el).fill')
        assert fill == ('rgb(72, 191, 255)' if confirmed else 'rgb(171, 230, 255)'), fill
        marker.locator('i').tap()
        expect(page.locator('.fr24-card')).to_contain_text('FAA flight origin' if confirmed else 'Probable departure from CYUL')
        assert set(calls) == {'traffic'}, calls
        print('PASS', profile, fill, calls)
        if not confirmed:
            # Blocked storage must leave the community feed in place and avoid spending any requests.
            page.evaluate("sessionStorage.setItem('vigie.adsbx.requests', 'invalid')")
            button = page.locator('[data-adsbx-snapshot]')
            button.tap()
            expect(page.locator('.map-tool.src-warn')).to_contain_text('No request sent')
            assert 'adsbx' not in calls
            page.evaluate("sessionStorage.removeItem('vigie.adsbx.requests')")
            page.once('dialog', lambda d: d.accept())
            button.tap()
            expect(marker.locator('.ac-l')).to_contain_text('ALT34', timeout=15000)
            page.locator('[data-adsbx-return]').tap()
            expect(marker.locator('.ac-l')).to_contain_text('TST12')
            expect(button).to_be_disabled()
            assert calls.count('adsbx') == 1 and not errors, (calls, errors)
            print('PASS ADS-B Exchange manual request, budget, return to adsb.lol and cooldown')
        page.close()
    browser.close()
