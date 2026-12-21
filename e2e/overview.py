"""National overview, offline. Use CHROME_BIN=/path/to/chrome python3 e2e/overview.py [base_url]."""
from datetime import datetime, timezone
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
errors = []


def visit(browser, width, height, touch=False, **prefs):
    page = browser.new_page(viewport=dict(width=width, height=height), has_touch=touch)
    page.set_default_timeout(7500)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.route('**/api/**', lambda r: r.fulfill(status=503, json={'error': 'offline'}))
    page.clock.set_fixed_time(datetime(2026, 12, 17, 4, 15, tzinfo=timezone.utc))
    state = {'state': {'prefs': {'demo': True, 'lang': 'en', **prefs}}, 'version': 2}
    page.add_init_script(f"if(!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))})")
    page.goto(BASE)
    page.wait_for_selector('.ov')
    return page


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    page = visit(browser, 1067, 1422, touch=True)
    page.evaluate('document.fonts.ready')
    for width, height, columns in [(1067,1422,2), (1024,1366,2), (1422,1067,4)]:
        page.set_viewport_size(dict(width=width, height=height))
        page.wait_for_function('n => getComputedStyle(document.querySelector(".ov-grid")).gridTemplateColumns.split(" ").length === n', arg=columns)
        assert page.evaluate('''() => {
          const bottom = document.querySelector('.app-foot').getBoundingClientRect().bottom;
          return bottom >= innerHeight - 25 && document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('.ov-grid .ov-runways b')].every(el =>
              el.offsetHeight < 2 * parseFloat(getComputedStyle(el).lineHeight));
        }'''), (width,height)
    page.close()
    print('PASS Full-height iPad hub layout and runway labels after rotation')
    page = visit(browser, 1440, 900)
    expect(page.locator('.ov h1')).to_have_text('National overview')
    expect(page.locator('[data-hub=CYUL]')).to_contain_text('06L')
    assert page.locator('.ov-code b').all_inner_texts() == ['CYUL', 'CYYZ', 'CYYC', 'CYVR']
    demand_events = page.locator('[data-overview-next] .ov-flows')
    expect(demand_events.first).to_contain_text('CYYZ')
    assert all(b.inner_text()[:4] in ['CYUL', 'CYYZ', 'CYYC', 'CYVR'] for b in demand_events.locator('button').all())
    expect(page.locator('.ov-jump')).not_to_contain_text('CYYT')
    expect(page.locator('[data-overview-now] > button.ov-item').filter(has_text='CYYT')).to_have_count(0)
    expect(page.locator('[data-overview-info] summary')).to_contain_text('CYYT')
    page.locator('[data-overview-info] summary').click()
    page.locator('[data-overview-info] .ov-item').filter(has_text='CYYT').click()
    expect(page.get_by_role('dialog')).to_contain_text('CAT II/III')
    page.keyboard.press('Escape')
    page.locator('[data-overview-next] .ov-item').filter(has_text='Closure starts').first.click()
    expect(page.get_by_role('dialog')).to_contain_text('E7504/26')
    page.keyboard.press('Escape')
    page.get_by_role('radio', name='12 h').click()
    expect(page.get_by_role('radio', name='12 h')).to_have_attribute('aria-checked', 'true')
    page.get_by_role('radio', name='All airports').click()
    expect(page.locator('[data-hub]')).to_have_count(11)
    expect(demand_events.filter(has_text='CYOW')).to_have_count(1)
    print('PASS Other airports keep weather alerts and show demand on request')
    page.locator('[data-hub=CYLW]').click()
    expect(page.get_by_role('dialog')).to_contain_text('Unavailable')
    page.keyboard.press('Escape')
    page.get_by_role('radio', name='Hubs').click()
    page.locator('[data-hub=CYUL]').click()
    page.locator('.ov-rsc button').first.click()
    expect(page.locator('dialog').last).to_contain_text('S0920/26')
    page.keyboard.press('Escape')
    expect(page.locator('.ov-detail')).to_be_visible()
    page.locator('.ov-actions button').first.click()
    expect(page.locator('[data-adm-toggle=CYUL]')).to_have_attribute('aria-expanded', 'true')
    page.keyboard.press('0')
    page.locator('[data-hub=CYVR]').click()
    page.locator('.ov-actions button').filter(has_text='Demand').click()
    expect(page.locator('.d-mini.on')).to_contain_text('CYVR')
    page.locator('.home-link').click()
    expect(page.locator('.ov')).to_be_visible()
    page.locator('[aria-controls="sidebar"]').click()
    expect(page.locator('.sidebar .brand')).to_be_focused()
    page.locator('.sidebar .sc-code').filter(has_text='CYOW').click()
    expect(page.get_by_role('dialog')).to_contain_text('CYOW')
    page.locator('.ov-actions button').filter(has_text='Demand').click()
    expect(page.locator('.d-mini.on')).to_contain_text('CYOW')
    expect(page.locator('.d-mini')).to_have_count(5)
    page.locator('.home-link').click()
    page.keyboard.press('4')
    expect(page.locator('.d-mini')).to_have_count(4)
    expect(page.locator('.d-mini').filter(has_text='CYOW')).to_have_count(0)
    print('PASS Explicit airport demand drill-down is temporary')
    page.locator('.home-link').click()
    page.locator('.ov-foot summary').click()
    expect(page.locator('.ov-foot')).to_contain_text('CYQM')
    page.close()
    print('PASS Four hubs, national alerts, NOTAM, RSC, airport details, demand and menu')

    page = visit(browser, 820, 1180, touch=True, lang='fr')
    # Seed history before React boots on reload. An in-flight feed update on the
    # previous page would otherwise overwrite a manual localStorage write.
    page.add_init_script("""(() => {
      const saved = JSON.parse(localStorage.getItem('vigie.v1'));
      const at = new Date(Date.now() - 60000).toISOString();
      saved.state.journal = {start: Date.now() - 120000, last: {}, entries: [
        {icao: 'CYUL', at, kind: 'rate', from: '40', to: '38'},
        {icao: 'CYOW', at, kind: 'rate', from: '24', to: '20'},
        {icao: 'CYOW', at, kind: 'wx', from: 'VFR', to: 'IFR'},
      ]};
      localStorage.setItem('vigie.v1', JSON.stringify(saved));
    })()""")
    page.reload()
    page.locator('[data-changes]').tap()
    expect(page.locator('.change-log li')).to_have_count(2)
    expect(page.locator('.change-log ol')).to_contain_text('VFR')
    expect(page.locator('.change-log ol')).not_to_contain_text('24 → 20')
    page.locator('[data-all-demand]').check()
    expect(page.locator('.change-log li')).to_have_count(3)
    page.locator('[data-all-demand]').uncheck()
    page.locator('.change-controls select').select_option('CYOW')
    expect(page.locator('.change-log li')).to_have_count(2)
    expect(page.locator('.change-log ol')).to_contain_text('24 → 20')
    page.close()
    print('PASS Handover limits demand by default and retains all weather and on-request rates')

    for lang, theme in [('fr', 'light'), ('en', 'dark')]:
        page = visit(browser, 820, 1180, True, lang=lang, theme=theme, wxLayout='stack', paused=['CYUL'])
        expect(page.locator('[data-hub=CYVR]')).to_contain_text('26L')
        expect(page.locator('[data-hub=CYUL]')).to_have_count(0)
        page.get_by_role('radio', name='Local', exact=True).tap()
        expect(page.locator('[data-overview-next] time').first).not_to_contain_text('Z')
        for width in [320, 375, 390, 600, 640, 768, 820, 980, 1024, 1100, 1245, 1366]:
            page.set_viewport_size(dict(width=width, height=850))
            page.evaluate('document.fonts.ready')
            overflow = page.evaluate("""() => [document.documentElement, ...document.querySelectorAll(
                '.ov-airport,.ov-header,.ov-item,.ov-pane header,.ov-detail,.ov-flow,.ov-links,.demo-flag,.topbar,.ov-demand'
            )].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)""")
            assert not overflow, (lang, width, overflow)
        page.set_viewport_size(dict(width=820, height=1180))
        page.locator('[data-hub=CYVR]').tap()
        page.locator('.ov-actions button').filter(has_text='Météo' if lang == 'fr' else 'Weather').tap()
        expect(page.locator('#wxs-CYVR .wxs-main')).to_have_attribute('aria-expanded', 'true')
        page.reload()
        expect(page.locator('.view-wx')).to_be_visible()
        expect(page.locator('html')).to_have_attribute('lang', lang)
        page.close()
    print('PASS EN/FR, touch, day/night, 12 widths, local time, paused airports and workspace restore')

    page = visit(browser, 1180, 780, demo=False)
    expect(page.locator('[data-feed-banner]')).to_be_visible()
    expect(page.locator('[data-hub=CYUL]')).to_contain_text('Unavailable')
    expect(page.locator('.ov-track i')).to_have_count(0)
    expect(page.locator('.ov')).not_to_contain_text('No priority alerts')
    page.close()
    page = visit(browser, 820, 1024, airports=['CYYT'], lang='fr')
    expect(page.locator('.ov-jump')).to_have_count(0)
    expect(page.locator('[data-overview-now] .ov-count')).to_have_text('0')
    expect(page.locator('[data-overview-info] summary')).to_contain_text('Pour information')
    expect(page.locator('.ov-airport.urgent')).to_have_count(0)
    page.close()
    page = visit(browser, 820, 1024, airports=['CYOW'])
    expect(page.locator('[data-hub=CYOW]')).to_be_visible()
    page.close()
    page = visit(browser, 820, 1024, airports=['CYUL'], paused=['CYUL'])
    expect(page.locator('.ov')).to_contain_text('No active airports')
    expect(page.locator('[data-hub]')).to_have_count(0)
    page.close()
    print('PASS Offline, custom scope and no active airports')
    assert not errors, errors
    browser.close()
