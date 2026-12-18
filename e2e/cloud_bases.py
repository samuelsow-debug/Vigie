"""Offline cloud profiles in METAR and TAF. Run from the project root with a local Vite URL."""
import json
import os
import re
import subprocess
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:5371'
assert urlsplit(base).hostname in ('localhost', '127.0.0.1', '::1')
fixtures = json.loads(subprocess.check_output(['node', '--import', 'tsx', '--input-type=module', '-e', """
  import { demoFeed } from './src/fixtures.ts';
  import { parseMetar } from './shared/metar.ts';
  const ids = ['CYUL'];
  const feeds = {};
  for (const name of ['wx','atis','notam','demand']) feeds[name] = await demoFeed(name, {ids});
  const header = feeds.wx.stations.CYUL.metar.raw.split(' ').slice(0,4).join(' ');
  const reports = ['15SM FEW005 SCT015 BKN028 OVC060', '1/4SM FG VV///', '15SM SKC']
    .map(weather => parseMetar(header+' '+weather+' 07/05 A2988'));
  console.log(JSON.stringify({feeds, reports}));
"""]))


def check(browser, width, lang, theme):
    mobile = width < 1000
    page = browser.new_page(viewport=dict(width=width, height=1100), is_mobile=mobile,
                            has_touch=mobile, device_scale_factor=2 if mobile else 1, service_workers='block')
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    feeds = fixtures['feeds']

    def mock(route):
        dest = urlsplit(route.request.url)
        if dest.netloc != urlsplit(base).netloc:
            return route.abort()
        if dest.path.startswith('/api/'):
            if 'what=' in dest.query:
                return route.fulfill(json=dict(configured=False, health='ok', reports=[], gaps=[], notices=[]))
            return route.fulfill(json=feeds.get(dest.path.split('/')[-1], {'configured': False, 'layers': []}))
        return route.continue_()

    page.route('**/*', mock)
    prefs = dict(view='wx', airports=['CYUL'], selected='CYUL', lang=lang, theme=theme,
                 demo=False, refreshSec=0, wxTab='metar', wxLayout='cards', sidebar=False)
    initial = json.dumps(dict(version=2, state=dict(prefs=prefs)))
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(initial)})")
    detail = page.locator('.wxd')
    rows = detail.locator('.cloud-row')
    fr = lang == 'fr'

    def observe(report):
        feeds['wx']['stations']['CYUL']['metar'] = fixtures['reports'][report]
        page.goto(base, wait_until='networkidle')
        if not detail.is_visible():
            page.locator('.wxcard').first.click()
        expect(rows.first).to_be_visible()

    def verify(order, ceiling):
        expect(rows).to_have_count(len(order))
        expect(detail.locator('.cloud-icons.solid')).to_have_count(0)
        for idx, cover in enumerate(order):
            row = rows.nth(idx)
            expect(row.locator('.cname')).to_contain_text(cover)
            expect(row.locator(f'svg.cloud-profile[data-cover="{cover}"]')).to_be_visible()
            assert row.evaluate('el => el.scrollWidth <= el.clientWidth + 1')
        expect(detail.locator('.cloud-row.cig')).to_have_count(1 if ceiling else 0)
        if ceiling:
            expect(detail.locator('.cloud-row.cig .cname')).to_contain_text(ceiling)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')

    observe(0)
    verify(['OVC', 'BKN', 'SCT', 'FEW'], 'BKN')
    expect(rows.first.locator('.cname')).to_contain_text('Couvert' if fr else 'Overcast')
    expect(rows.first).to_contain_text('8/8')
    expect(rows.nth(1).locator('.cbase')).to_contain_text(re.compile(r'2[,\s]?800\s*(ft|pi)'))
    detail.locator('.pill-tabs [role=tab]').nth(1).click()
    verify(['OVC', 'FEW'], 'OVC')
    detail.locator('.tafline.k-PROB').first.click()
    verify(['VV'], 'VV')
    expect(rows.first.locator('.cbase')).to_contain_text('200')
    expect(rows.first.locator('.cname')).to_contain_text('Visibilité verticale' if fr else 'Vertical visibility')
    expect(rows.first).not_to_contain_text('8/8')
    observe(1)
    verify(['VV'], None)
    expect(rows.first.locator('.cbase')).to_contain_text(re.compile('inconnu' if fr else 'unknown', re.I))
    expect(rows.first).not_to_contain_text('8/8')
    observe(2)
    expect(rows.first.locator('.cname')).to_contain_text('SKC')
    expect(rows.locator('svg.cloud-profile')).to_have_count(0)
    assert not errors, errors
    print('PASS', width, lang, theme, 'METAR layers, TAF selection, VV, SKC and layout', flush=True)
    page.close()


with sync_playwright() as pw:
    engine = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.getenv('CHROME_BIN', '/usr/bin/chromium'), args=['--no-sandbox'])
    for case in [(1440, 'en', 'light'), (820, 'fr', 'dark'), (390, 'en', 'dark'), (390, 'fr', 'light')]:
        check(engine, *case)
    engine.close()
