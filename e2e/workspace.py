"""Exercise modal focus, input, fullscreen, tablet navigation and a failed section load.
Run against the local build with CHROME_BIN=/path/to/chrome python3 e2e/workspace.py [base_url].
"""
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
expect.set_options(timeout=15000)


def open_workspace(browser, *, fallback=False):
    page = browser.new_page(service_workers='block', viewport={'width': 1440, 'height': 900})
    page.on('pageerror', lambda e: errors.append(str(e)))
    # Synthetic feeds only. The auxiliary chart data is not needed here.
    page.route('**/api/**', lambda route: route.fulfill(json={'configured': False}))
    state = {'state': {'prefs': {'view': 'ops', 'lang': 'fr', 'demo': True, 'airports': ['CYUL', 'CYYZ']}}, 'version': 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))});")
    if fallback:
        page.add_init_script("Element.prototype.requestFullscreen = undefined; Element.prototype.webkitRequestFullscreen = undefined;")
    page.goto(BASE + '/')
    page.wait_for_selector('#rw-CYUL')
    return page


def check_fullscreen(page, fallback=False):
    page.keyboard.press('9')
    panel = page.locator('#notams')
    button = panel.locator('.panel-actions button[aria-label="Plein écran"]')
    button.click()
    page.wait_for_selector('#notams.is-max' if fallback else '#notams:fullscreen')
    expect(panel.locator('.panel-notice')).to_be_visible()
    panel.locator('.band.cat-RWY_CLOSURE').first.click()
    expect(page.get_by_role('dialog')).to_contain_text('E7504/26')
    # "visible" alone is insufficient. A sibling of a full-screen element can have a
    # nonempty bounding box and still be behind the panel.
    page.locator('.drawer .seg button').first.click()
    page.locator('.drawer-h button').click()
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(panel.locator('.panel-actions button[aria-label="Quitter le plein écran"]')).to_be_visible()
    panel.locator('.panel-actions button[aria-label="Quitter le plein écran"]').click()
    expect(page.locator('#notams.is-full')).to_have_count(0)
    page.keyboard.press('1')
    page.wait_for_selector('#rw-CYUL')
    print('PASS NOTAM details above', 'CSS' if fallback else 'native', 'full screen')


errors = []
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    page = open_workspace(browser)
    add = page.locator('.scope-acts button').last
    add.click()
    search = page.locator('input.search')
    expect(search).to_be_focused()
    search.fill('CYUL')
    search.press('Enter')
    expect(search).to_be_focused()
    expect(page.locator('.results')).to_contain_text('Déjà dans la liste')
    search.fill('Sept-Iles')
    expect(page.locator('.results .res').first).to_contain_text('CYZV')
    search.press('Enter')
    expect(page.locator('.scope')).to_contain_text('CYZV')
    expect(add).to_be_focused()
    print('PASS airport search, duplicate handling and focus restoration')

    settings = page.locator('.side-foot button').first
    settings.click()
    page.keyboard.press('2')
    page.keyboard.press('u')
    expect(page.locator('.view-ops')).to_have_count(1)
    assert page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.timeMode") == 'utc'
    age = page.locator('.drawer input[aria-label^="METAR/SPECI"]')
    age.fill('')
    age.press_sequentially('90')
    age.press('Enter')
    expect(age).to_have_value('90')
    age.fill('999')
    expect(age).to_have_attribute('aria-invalid', 'true')
    age.press('Tab')
    expect(age).to_have_value('90')
    page.once('dialog', lambda dialog: dialog.dismiss())
    page.locator('.drawer .danger').click()
    expect(age).to_have_value('90')
    page.keyboard.press('Escape')
    expect(settings).to_be_focused()
    print('PASS settings, guarded reset and keyboard shortcuts')

    check_fullscreen(page)
    page.set_viewport_size({'width': 820, 'height': 1180})
    menu = page.locator('[aria-controls="sidebar"]')
    expect(menu).to_have_attribute('aria-expanded', 'false')
    menu.click()
    expect(page.locator('.sidebar .nav .on')).to_be_focused()
    page.keyboard.press('Escape')
    expect(menu).to_be_focused()
    menu.click()
    page.set_viewport_size({'width': 1366, 'height': 1024})
    expect(page.locator('.shell.menu-open')).to_have_count(0)
    expect(page.locator('.workspace[inert]')).to_have_count(0)
    lang = page.locator('.topbar-r [role=radio]').last
    lang.focus()
    page.keyboard.press('ArrowLeft')
    expect(page.locator('html')).to_have_attribute('lang', 'en')
    print('PASS menu on rotation, focus and keyboard language switch')

    page.route('**/assets/Mail-*.js', lambda route: route.abort())
    page.locator('.nav').get_by_role('button', name='Emails', exact=True).click()
    expect(page.locator('[data-view-error]')).to_be_visible()
    page.locator('.nav').get_by_role('button', name='Runways', exact=True).click()
    expect(page.locator('#rw-CYUL')).to_be_visible()
    print('PASS failed section isolated from the rest of the workspace')
    page.close()
    page = open_workspace(browser, fallback=True)
    check_fullscreen(page, fallback=True)
    page.close()
    browser.close()
    assert not errors, errors
