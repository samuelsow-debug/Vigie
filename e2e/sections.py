"""Exercise the section editor on a production build with offline demo data.
Serve dist locally, then run python3 e2e/sections.py [base_url]. Use AS_WEBKIT=1 for WebKit.
"""
import json
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8787'
default = 'S192345678'


def run(browser, width, height, fr, touch):
    page = browser.new_page(viewport=dict(width=width, height=height), is_mobile=touch, has_touch=touch)
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.route('**/*', lambda r: r.continue_() if urlsplit(r.request.url).netloc == urlsplit(base).netloc
               and not urlsplit(r.request.url).path.startswith('/api/') else r.abort())
    prefs = dict(lang='fr' if fr else 'en', theme='dark' if fr else 'light', view='ops', sidebar=True,
                 demo=True, airports=['CYUL', 'CYYZ'], selected='CYUL', refreshSec=0)
    state = json.dumps(dict(state=dict(prefs=prefs), version=2))
    page.add_init_script(f"if (!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1',{json.dumps(state)})")
    page.set_default_timeout(5000)
    page.goto(base)
    loc = page.locator
    click = lambda node: node.tap() if touch else node.click()
    menu = loc('button[aria-controls=sidebar]')
    edit = page.get_by_role('button', name='Modifier les sections' if fr else 'Edit sections', exact=True)
    dialog = page.get_by_role('dialog')
    row = loc('.section-row')
    save = loc('.section-save')
    reset = dialog.get_by_role('button', name='Réinitialiser le menu' if fr else 'Reset menu')
    cancel = dialog.get_by_role('button', name='Annuler' if fr else 'Cancel')
    keys = lambda selector='.nav': ''.join(loc(selector+' button[aria-keyshortcuts]').evaluate_all(
        "buttons => buttons.map(b => b.getAttribute('aria-keyshortcuts'))"))

    def open_sidebar():
        menu.wait_for()
        if not loc('#sidebar').is_visible():
            click(menu)
        expect(edit).to_be_visible()

    open_sidebar()
    assert keys() == default
    click(edit)
    expect(row).to_have_count(10)
    expect(row.first.locator('.move-up')).to_be_disabled()
    expect(row.last.locator('.move-down')).to_be_disabled()
    expect(reset).to_be_disabled()
    assert dialog.evaluate('d => [...d.querySelectorAll("footer,.section-scroll,.section-editor")].every(e => e.scrollWidth <= e.clientWidth + 1)')
    expect(save).to_be_in_viewport()
    click(row.first.locator('.move-down'))
    click(row.nth(2).locator('.move-up'))
    click(row.nth(2).get_by_role('checkbox'))  # Shift desk
    click(cancel)
    assert keys() == default

    click(edit)
    if touch:
        click(row.first.locator('.move-down'))
        click(row.nth(1).locator('.move-down'))
    else:
        start = row.first.locator('.section-grip').bounding_box()
        end = row.nth(2).locator('.section-grip').bounding_box()
        page.mouse.move(start['x'] + 12, start['y'] + 15)
        page.mouse.down()
        page.mouse.move(end['x'] + 12, end['y'] + 15, steps=14)
        expect(loc('.moving')).to_have_count(1)
        page.mouse.up()
        # Move from the grip to the checkbox after dropping. dnd-kit suppresses the release click.
        target = row.first.get_by_role('checkbox').bounding_box()
        page.mouse.move(target['x'] + 10, target['y'] + 10, steps=12)
    expect(row.nth(2)).to_contain_text('Quart NOC' if fr else 'Shift desk')
    click(row.first.get_by_role('checkbox'))  # hide the active Runways button
    expect(row.first.get_by_role('checkbox')).not_to_be_checked()
    click(row.last.get_by_role('checkbox'))
    click(save)
    expect(dialog).to_have_count(0)
    assert keys() == '9S234567', keys()
    expect(loc('#runways')).to_be_attached()
    expect(loc('.sc-code')).to_have_count(2)
    page.reload()
    open_sidebar()
    assert keys() == '9S234567'
    click(edit)
    expect(row.first.get_by_role('checkbox')).not_to_be_checked()
    click(row.first.get_by_role('checkbox'))
    click(save)
    assert keys() == '19S234567'
    expect(loc('.nav button[aria-current=page]')).to_have_attribute('aria-keyshortcuts', '1')

    if width > 1100:
        page.keyboard.press('s')
        expect(loc('.nav button[aria-current=page]')).to_have_attribute('aria-keyshortcuts', 'S')
        page.keyboard.press('1')
        click(menu)
        assert keys('.icon-rail') == '19S234567'
        click(edit)
        click(reset)
        page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
        assert keys('.icon-rail') == '19S234567'
        click(menu)
    click(edit)
    for checkbox in row.get_by_role('checkbox').all():
        if checkbox.is_checked():
            click(checkbox)
    click(save)
    assert keys() == ''
    expect(loc('#sidebar .home-brand')).to_be_visible()
    click(edit)
    click(reset)
    click(save)
    assert keys() == default
    assert not errors, errors
    print('PASS', width, height, 'fr' if fr else 'en', 'touch' if touch else 'mouse', 'reorder, visibility, storage, reset')
    page.close()


with sync_playwright() as pw:
    if os.getenv('AS_WEBKIT'):
        b = pw.webkit.launch(executable_path=pw.webkit.executable_path)
    else:
        b = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN'), args=['--no-sandbox'])
    for config in [(1440, 900, False, False), (820, 1180, True, True), (1180, 820, False, True), (320, 640, True, True)]:
        run(b, *config)
    b.close()
