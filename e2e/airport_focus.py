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
# A missing quarter in CYUL's third forecast hour must leave a gap, not a low bar.
del feeds['demand']['airports']['CYUL']['data']['buckets'][13]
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
    page.clock.set_fixed_time(feeds['demand']['generatedAt'])
    page.add_init_script(f"if (!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1', {json.dumps(initial)})")
    page.goto(base)
    focus = page.locator('[data-airport-focus]')
    airport = focus.locator('select[data-airport-select]')
    toolbar = page.locator('[data-work-tools]')
    summary = focus.locator('[data-airport-summary]')
    detail = focus.locator('#focus-demand')

    def press(button):
        button.tap() if touch else button.click()

    def chart(scope, style):
        plot = scope.locator('.dchart')
        expect(plot).to_be_visible()
        expect(plot).to_have_attribute('data-chart-style', style)
        expect(scope.get_by_role('radio', name=style.upper(), exact=True)).to_be_checked()
        return plot

    def switch_style(scope, style):
        press(scope.get_by_role('radio', name=style.upper(), exact=True))
        chart(scope, style)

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
    plot = chart(summary, 'aadc')
    expect(plot.locator('.d-hit')).to_have_count(6)
    quarters = feeds['demand']['airports']['CYYZ']['data']['buckets']
    totals = [str(sum(b['total'] for b in quarters[i:i+4])) for i in range(4, 28, 4)]
    expect(plot.locator('.d-total')).to_have_text(totals)
    expect(plot.locator('.fsm-aar')).to_have_css('stroke', 'rgb(0, 0, 0)')
    press(plot.locator('.d-hit').nth(2))
    expect(plot.locator('.d-hit').nth(2)).to_have_attribute('aria-pressed', 'true')
    expect(plot.locator('.dc-picked')).to_be_visible()
    check('CYYZ')
    show('demand', '#focus-demand .d-chartbox', 'CYYZ')
    chart(detail, 'aadc')
    if width == 1440:
        # Sub-hourly bins scale capacity, while the published AAR stays hourly.
        rate = detail.locator('.d-aar-l').first.text_content()
        for minutes in [15, 30, 60]:
            press(detail.get_by_role('radio', name=f'{minutes} min', exact=True))
            expect(detail.locator('.d-aar-l').first).to_have_text(rate)
            expect(detail.locator('.d-hit')).to_have_count(len(quarters)*15//minutes)
    switch_style(detail, 'fsm')
    expect(detail.locator('.fsm-aar')).to_have_css('stroke', 'rgb(255, 255, 255)')
    show('summary', '[data-airport-summary]', 'CYYZ')
    chart(summary, 'fsm')
    switch_style(summary, 'aadc')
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
    chart(detail, 'aadc')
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
    expect(summary.locator('.dchart')).to_have_count(0)
    close()
    expect(page.locator('#rw-CYUL .rwc-id')).to_have_attribute('aria-pressed', 'true')
    expect(page.locator('.rwcard')).to_have_count(len(ids))
    saved = page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs")
    for key in ['view', 'selected', 'airports', 'demandAirports', 'notamScope', 'wxTab', 'wxLayout']:
        assert saved[key] == prefs[key], (key, saved[key])
    assert saved['wxDisc']['other'] == 'CYOW'
    open_from(toolbar, 'CYUL')
    plot = chart(summary, 'aadc')
    expect(plot.locator('.d-hit')).to_have_count(5)
    expect(plot.locator('.d-gap')).to_have_count(1)
    assert plot.locator('.fsm-aar').get_attribute('d').count('M') == 2
    switch_style(summary, 'fsm')
    expect(plot.locator('.d-gap')).to_have_count(1)
    close(escape=True)
    page.keyboard.press('4')
    main = page.locator('#demand')
    chart(main, 'fsm')
    page.reload()
    chart(main, 'fsm')
    switch_style(main, 'aadc')
    press(page.locator('.home-link'))
    press(page.locator('[data-hub=CYYZ]'))
    open_from(page.locator('dialog .ov-detail'), 'CYYZ')
    chart(summary, 'aadc')
    close()
    expect(page.locator('.ov')).to_be_visible()
    assert not errors, errors
    print('PASS', width, lang, theme, 'AADC/FSM, touch details, gaps, persistence, scope and return', flush=True)
    page.close()


with sync_playwright() as pw:
    engine = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.getenv('CHROME_BIN', '/usr/bin/chromium'), args=['--no-sandbox'])
    for case in [(1440, 900, 'en', 'light'), (820, 1180, 'fr', 'dark'), (390, 844, 'fr', 'light')]:
        verify(engine, *case)
    engine.close()
