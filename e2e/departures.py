"""Local iPad WebKit check using invented flights. No external requests."""
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, expect

base = sys.argv[1]
flight = dict(h='abc123', c='TST12', lat=45.53, lon=-73.675, trk=43, gs=185,
              vr=1600, a=2350, age=2, src='adsb_icao')
now = datetime.now(timezone.utc).isoformat()
soon = lambda m: (datetime.now(timezone.utc) + timedelta(minutes=m)).isoformat()
calls = []

def respond(route):
    url = urlparse(route.request.url)
    query = parse_qs(url.query)
    what = query.get('what', [''])[0]
    body = dict(ok=True, airports={}, stations={}, perSite={}, sources=[], layers=[], notams=[],
                rsc={}, removed=dict(expired=[], cancelled=[], replaced=[]))
    if url.path == '/api/tracks':
        calls.append(what)
        if what == 'traffic':
            body = dict(configured=True, fetchedAt=now, ac=[flight], total=1, source='adsb.fi',
                        area={k:float(query[k][0]) for k in ('lat','lon','r')})
    elif url.path == '/api/demand' and 'CYYZ' in query.get('ids',[''])[0]:
        flights = [dict(acid='TST12',origin='CYUL',etd='A27/0000',eta='E27/0100',etdIso=soon(-5),etaIso=soon(60))] if confirmed else []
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
        assert page.locator('[data-adsbx-snapshot]').count() == 0
        page.close()
    browser.close()
