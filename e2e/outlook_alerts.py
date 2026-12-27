"""Public alerts in the weather outlook open their official announcement. Every API answer is mocked.
Usage: python3 e2e/outlook_alerts.py [base_url]"""
import json, os, sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
URL = 'https://weather.gc.ca/warnings/report_e.html?qc1#1639'
city = dict(city='Montréal', issued='2026-12-27T15:00:00Z', periods=[], hourly=[], warnings=[
    dict(type='statement', priority='low', description='SPECIAL WEATHER STATEMENT', url=URL),
    dict(type='warning', priority='high', description='WIND WARNING', url=None)])


def api(r):
    if '/api/outlook' in r.request.url:
        return r.fulfill(json=dict(generatedAt='2026-12-27T16:00:00Z', wx={}, sources=[], city=dict(CYUL=dict(en=city, fr=city, errors=[]))))
    r.fulfill(json=dict(ok=True, airports={}, stations={}, perSite={}, sources=[], layers=[], notams=[], rsc={}, removed=dict(expired=[], cancelled=[], replaced=[])))


with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH'), args=['--no-sandbox'])
    for lang, size in [('en', (1300, 900)), ('fr', (390, 844))]:
        page = b.new_page(viewport=dict(width=size[0], height=size[1]))
        page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(BASE + '/') else r.abort())
        page.route('**/api/**', api)
        st = dict(version=2, state=dict(prefs=dict(view='outlook', lang=lang, sidebar=False, demo=False)))
        page.add_init_script("localStorage.setItem('vigie.v1'," + json.dumps(json.dumps(st)) + ")")
        page.goto(BASE + '/')
        links = page.locator('#outlook a[data-alert]')
        links.first.wait_for(timeout=8000)
        assert {a.get_attribute('href') for a in links.all()} == {URL}, 'wrong link'
        assert links.count() == 2 and 'noopener' in links.first.get_attribute('rel'), links.count()
        assert 'WIND WARNING' in page.locator('#outlook').inner_text()
        page.locator('#outlook .ol-card').first.screenshot(path=f'/tmp/outlook-alerts-{lang}.png')
        print('PASS', lang, links.first.get_attribute('title'))
        page.close()
    b.close()
