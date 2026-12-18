"""Check keyboard jumps, short screens, weather navigation and empty/error states.
Usage: CHROME_BIN=/path/to/chrome python3 e2e/responsive_navigation.py [base_url]
"""
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
errors = []


def boot(browser, width, height, *, lang='fr', touch=True, demo=True, **prefs):
    page = browser.new_page(viewport={'width': width, 'height': height}, has_touch=touch)
    page.on('pageerror', lambda e: errors.append(str(e)))
    state = {'state': {'prefs': {'demo': demo, 'lang': lang, 'view': 'ops', **prefs}}, 'version': 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))});")
    # Offline tests. No operational feeds or credentials are needed.
    page.route('**/api/**', lambda route: route.fulfill(status=503, json={'error': 'offline'}))
    page.goto(BASE)
    page.wait_for_selector('main .panel')
    page.evaluate('document.fonts.ready')
    return page


def visible_below_bar(page, selector):
    page.wait_for_function("""selector => {
      const item = document.querySelector(selector)?.getBoundingClientRect();
      const bar = document.querySelector('.topbar').getBoundingClientRect();
      return item && item.height > 0 && item.top >= bar.bottom && item.bottom <= innerHeight;
    }""", arg=selector)


with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=os.environ.get('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    page = boot(browser, 1440, 900, touch=False)
    page.locator('#rw-CYYZ .rwc-id').press('Enter')
    expect(page.locator('#rw-CYYZ .rwc-id')).to_have_attribute('aria-pressed', 'true')
    page.locator('.rw-to-notams').click()
    visible_below_bar(page, '#notams > .panel-h')
    # Runways and NOTAMs are separate sections. Return before selecting an airport.
    page.keyboard.press('1')
    expect(page.locator('#rw-CYYZ')).to_be_visible()
    page.locator('.sc-code').first.click()
    visible_below_bar(page, '#rw-CYUL .rwc-id')
    page.close()
    print('PASS Desktop keyboard selection and sticky-header clearance')

    for lang, layout in [('fr', 'cards'), ('en', 'stack')]:
        page = boot(browser, 390, 844, lang=lang, view='wx', wxLayout=layout)
        for width in (320, 360, 390, 451, 768, 820, 1180):
            page.set_viewport_size({'width': width, 'height': 844})
            overflow = page.evaluate("""() => {
              const elements = [document.documentElement, ...document.querySelectorAll(
                '.clock, .topbar .seg button, .refresh .btn, .demo-flag')];
              return elements.filter(e => e.scrollWidth > e.clientWidth + 1)
                .map(e => [e.tagName, e.className, e.scrollWidth, e.clientWidth]);
            }""")
            assert not overflow, (lang, width, overflow)
        page.set_viewport_size({'width': 390, 'height': 844})
        station = page.locator('.wxcard, .wxs-main').last
        station.tap()
        visible_below_bar(page, '.wxd-h')
        expect(page.locator('.demo-flag')).to_be_in_viewport()
        page.locator('.back-btn').tap()
        expect(page.locator('.wxd-h')).not_to_be_visible()
        expect(station).to_be_focused()
        expect(station).to_be_in_viewport()
        page.set_viewport_size({'width': 844, 'height': 390})
        page.locator('.topbar .ghost').tap()
        expect(page.locator('.workspace')).to_have_attribute('inert', '')
        page.locator('.sc-code').last.tap()
        expect(page.locator('.sidebar')).not_to_be_visible()
        expect(page.locator('.workspace[inert]')).to_have_count(0)
        page.locator('.topbar .ghost').tap()
        page.locator('.side-foot button').first.tap()
        expect(page.locator('.drawer')).to_be_visible()
        page.close()
        print(f'PASS {lang} toolbar, {layout} weather detail and return, landscape airport and settings controls')

    page = boot(browser, 820, 1000, airports=['CYUL'], paused=['CYUL'])
    expect(page.locator('#runways .empty')).to_be_visible()
    expect(page.locator('#runways .calm')).to_have_count(0)
    page.close()
    page = boot(browser, 1180, 820, demo=False, view='demand', lang='en')
    expect(page.locator('.demo-flag')).to_have_count(0)
    expect(page.locator('#demand .note.warn')).to_contain_text('offline')
    expect(page.locator('#demand')).not_to_contain_text('Loading…')
    page.locator('#demand [data-edit-ap]').click()
    expect(page.locator('.d-edit')).to_be_visible()
    page.close()
    print('PASS Empty monitoring scope and offline Demand airport editor')
    browser.close()
assert not errors, errors
