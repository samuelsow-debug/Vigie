"""Run against the built app served on localhost, with model and weather fixtures."""
from datetime import datetime
import json
import os
import subprocess
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import expect, sync_playwright

base = 'http://127.0.0.1:5371'
feeds = json.loads(subprocess.check_output(['node', '--import', 'tsx', 'e2e/feed_fixture.ts', 'CYUL,CYOW']))
now = int(datetime.fromisoformat(feeds['demand']['generatedAt']).timestamp() * 1000)
requests = []
errors = []


def mock(route):
    url = urlsplit(route.request.url)
    if url.netloc != urlsplit(base).netloc:
        return route.abort()
    if url.path == '/' and route.request.resource_type == 'fetch':
        return route.fulfill(content_type='text/html', body='<script type="module" src="/assets/index-new.js"></script>')
    if not url.path.startswith('/api/'):
        return route.continue_()
    args = parse_qs(url.query)
    if args.get('what') == ['model']:
        model, airport = args['model'][0], args['icao'][0]
        requests.append((airport, model))
        if model == 'rdps' or requests.count((airport, model)) == 2:
            return route.fulfill(status=503, json=dict(issue='timeout'))
        return route.fulfill(json=dict(icao=airport, model=model, fetchedAt=now, run=now,
            samples=[dict(at=now+i*3600000, types=[1], rate=1) for i in range(1, 8)]))
    if 'what' in args:
        return route.fulfill(json=dict(configured=False, reports=[], gaps=[], notices=[]))
    return route.fulfill(json=feeds.get(url.path.split('/')[-1], {'configured': False, 'layers': []}))


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/chromium'))
    page = browser.new_page(viewport=dict(width=960, height=1280), has_touch=True, is_mobile=True, service_workers='block')
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/*', mock)
    prefs = dict(view='wx', airports=['CYUL', 'CYOW'], selected='CYUL', lang='en',
                 sidebar=False, refreshSec=0, demo=False, wxTab='metar', wxLayout='stack')
    initial = json.dumps(dict(version=2, state=dict(prefs=prefs)))
    page.clock.install(time=feeds['demand']['generatedAt'])
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(initial)})")
    page.goto(base)
    expect(page.get_by_text('Vigie update available', exact=False)).to_be_visible()
    page.locator('#wxs-CYUL .wxs-main').click(timeout=5000)
    tab = page.get_by_role('tab', name='Models')
    expect(tab).to_be_visible()
    page.clock.fast_forward(4000)
    page.wait_for_timeout(400)
    assert ('CYUL', 'gfs') in requests and ('CYOW', 'gfs') in requests, requests
    tab.click()
    fc = page.locator('.model-fc')
    expect(fc).to_contain_text('Fetched')
    fc.get_by_text('Refresh', exact=True).click()
    expect(fc).to_contain_text('Previous forecast shown')
    expect(fc).to_contain_text('Fetched')
    page.clock.fast_forward(16000)
    expect(fc).not_to_contain_text('Previous forecast shown')
    assert requests.count(('CYUL', 'gfs')) == 3, requests
    fc.get_by_text('RDPS', exact=True).click()
    expect(fc).to_contain_text('Request timed out')
    expect(fc).not_to_contain_text('Fetched')
    expect(tab).to_be_visible()
    fc.get_by_text('GFS', exact=True).click()
    expect(fc).to_contain_text('Fetched')
    page.set_viewport_size(dict(width=375, height=812))
    expect(tab).to_be_in_viewport()
    assert not errors, errors
    browser.close()
