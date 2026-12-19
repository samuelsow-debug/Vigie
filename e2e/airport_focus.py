"""Single-airport workspace. From the project root, pass a local Vite URL and CHROME_BIN or AS_WEBKIT=1."""
import json
import os
import subprocess
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:5371'
assert urlsplit(base).hostname in ('localhost', '127.0.0.1', '::1')
ids = ['CYUL', 'CYYZ', 'CYOW']
feeds = json.loads(subprocess.check_output(['node', '--import', 'tsx', 'e2e/feed_fixture.ts', ','.join(ids)]))
# A station with no AADC coverage must not inherit another airport's chart.
feeds['demand']['airports']['CYOW'] = dict(ok=False, covered=False)
expect.set_options(timeout=10000)


def mock(route):
    dest = urlsplit(route.request.url)
    if dest.netloc != urlsplit(base).netloc:
        return route.abort()
    if dest.path.startswith('/api/'):
        if 'what=' in dest.query:
            return route.fulfill(json=dict(configured=False, health='ok', reports=[], gaps=[], notices=[]))
        return route.fulfill(json=feeds.get(dest.path.split('/')[-1], {'configured': False, 'layers': []}))
    return route.continue_()


def verify(browser, width, height, lang, theme):
    touch = width < 1100
    page = browser.new_page(viewport=dict(width=width, height=height), has_touch=touch,
                            is_mobile=touch, service_workers='block')
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.context.route('**/*', mock)
    prefs = dict(view='ops', airports=ids, selected='CYUL', lang=lang, theme=theme,
                 sidebar=False, refreshSec=0, demo=False, wxTab='metar', wxLayout='stack',
                 wxDisc=dict(other='CYOW'), notamScope='all', demandAirports=['CYUL'])
    initial = json.dumps(dict(version=2, state=dict(prefs=prefs)))
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(initial)})")
    page.goto(base)
    focus = page.locator('[data-airport-focus]')
    airport = focus.locator('select[data-airport-select]')
    toolbar = page.locator('[data-work-tools]')
    summary = focus.locator('[data-airport-summary]')

    def press(button):
        button.tap() if touch else button.click()

    def check(icao):
        expect(focus).to_have_attribute('data-airport-focus', icao)
        expect(airport).to_have_value(icao)
        assert focus.evaluate('el => el.scrollWidth <= el.clientWidth + 1'), (width, icao, 'overflow')
        assert focus.evaluate('el => el.closest("dialog[open]") !== null')

    def open_from(scope, icao):
        press(scope.locator(f'[data-airport-open="{icao}"]'))
        expect(summary).to_be_visible()
        check(icao)
        for other in set(ids) - {icao}:
            expect(summary).not_to_contain_text(other)

    def show(tab, selector, icao):
        press(focus.locator(f'[data-airport-tab="{tab}"]'))
        expect(focus.locator(selector)).to_be_visible()
        check(icao)

    def close(escape=False):
        if escape:
            page.keyboard.press('Escape')
        else:
            press(focus.locator('[data-airport-exit]'))
        expect(focus).to_have_count(0)

    expect(page.locator('#rw-CYYZ .rwc-rwys').first).to_contain_text('06R')
    open_from(page.locator('#rw-CYYZ'), 'CYYZ')
    expect(summary.locator('.solo-ops')).to_contain_text('06R')
    expect(summary.locator('.solo-wx')).to_contain_text('SHRA')
    expect(summary.locator('.solo-hourly time')).to_have_count(6)
    press(summary.locator('.solo-events button.solo-line').filter(has_text='TAF PROB').first)
    expect(focus.locator('.tafline.k-PROB[aria-pressed=true]')).to_be_visible()
    show('ops', '.rwcard', 'CYYZ')
    assert focus.locator('.rwcard').evaluate('el => el.clientWidth >= el.parentElement.clientWidth - 4')
    expect(focus.locator('.rwc-code')).to_contain_text('CYYZ')
    expect(focus.locator('.rwc-rwys').first).to_contain_text('06R')
    show('wx', '.wxd', 'CYYZ')
    expect(focus.locator('.wxd pre.raw').first).to_contain_text('SPECI CYYZ')
    expect(focus.locator('.wxcard, .wxs-main')).to_have_count(0)
    press(focus.locator('.pill-tabs [role=tab]').nth(2))
    expect(focus.locator('[data-wd-icao]')).to_have_text('CYYZ')
    expect(focus.locator('.wd-other')).to_have_count(0)
    show('notams', '#focus-notams [data-g=CYYZ]', 'CYYZ')
    expect(focus.locator('[data-g=CYUL], [data-g=CYOW]')).to_have_count(0)
    airport.select_option('CYUL')
    expect(focus.locator('#focus-notams [data-g=CYUL]')).to_be_visible()
    expect(focus.locator('[data-g=CYYZ]')).to_have_count(0)
    check('CYUL')
    show('demand', '#focus-demand .d-chartbox', 'CYUL')
    expect(focus.locator('.d-title b').first).to_have_text('CYUL')
    airport.select_option('CYYZ')
    expect(focus.locator('.d-title b').first).to_have_text('CYYZ')
    expect(focus.locator('.d-mini, .dc-compare-trigger, [data-edit-ap]')).to_have_count(0)
    check('CYYZ')
    airport.select_option('CYOW')
    expect(focus.locator('#focus-demand [data-dc-empty]')).to_be_visible()
    expect(focus.locator('.d-main')).to_have_count(0)
    check('CYOW')
    show('map', '#focus-map', 'CYOW')
    expect(focus.locator('[data-home]')).to_contain_text('CYOW')
    show('summary', '[data-airport-summary]', 'CYOW')
    close()
    expect(page.locator('#rw-CYUL .rwc-id')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('.rwcard')).to_have_count(len(ids))
    saved = page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs")
    for key in ['view', 'selected', 'airports', 'demandAirports', 'notamScope', 'wxTab', 'wxLayout']:
        assert saved[key] == prefs[key], (key, saved[key])
    assert saved['wxDisc']['other'] == 'CYOW'
    open_from(toolbar, 'CYUL')
    close(escape=True)
    press(page.locator('.home-link'))
    press(page.locator('[data-hub=CYYZ]'))
    open_from(page.locator('dialog .ov-detail'), 'CYYZ')
    close()
    expect(page.locator('.ov')).to_be_visible()
    assert not errors, errors
    print('PASS', width, lang, theme, 'summary, single-station details, scope and return', flush=True)
    page.close()


with sync_playwright() as pw:
    engine = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.getenv('CHROME_BIN', '/usr/bin/chromium'), args=['--no-sandbox'])
    for case in [(1440, 900, 'en', 'light'), (820, 1180, 'fr', 'dark'), (390, 844, 'fr', 'light')]:
        verify(engine, *case)
    engine.close()
