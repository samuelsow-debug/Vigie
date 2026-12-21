"""Offline checks for the shared workspace. Test both mouse and touch with synthetic feeds."""
from datetime import datetime, timezone
from urllib.parse import urlsplit
import json
import os
import sys
from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8787'
expect.set_options(timeout=12500)


def verify(browser, width, height, fr, touch):
    page = browser.new_page(viewport=dict(width=width, height=height), has_touch=touch, is_mobile=touch)
    page.set_default_timeout(12500)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/*', lambda r: r.continue_() if urlsplit(r.request.url).netloc == urlsplit(base).netloc
               and '/api/' not in r.request.url else r.abort())
    page.clock.set_fixed_time(datetime(2026, 12, 17, 4, 15, tzinfo=timezone.utc))
    prefs = dict(view='overview', demo=True, refreshSec=0, lang='fr' if fr else 'en', theme='dark' if fr else 'light',
                 sectionOrder=['map','shift','ops','notams','wx','demand','outlook','liveatc','flightaware','mail'],
                 hiddenSections=['liveatc'])
    state = json.dumps(dict(version=2, state=dict(prefs=prefs)))
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(state)})")
    page.goto(base)
    loc = page.locator
    go = lambda selector: loc(selector).tap() if touch else loc(selector).click()
    expect(loc('[data-overview-info] summary')).to_contain_text('CYYT')
    expect(loc('.ov-jump')).to_be_in_viewport()
    expect(loc('.ov-links button').first).to_have_text('Carte' if fr else 'Map')
    expect(loc('.ov-grid .ov-spark')).to_have_count(4)
    go('.ov-jump')
    expect(loc('[data-overview-now]')).to_be_focused()
    expect(loc('[data-overview-now] .ov-item').first).to_be_in_viewport()
    go('[aria-controls=sidebar]')
    expect(loc('.side-foot')).to_be_in_viewport()
    go('.side-collapse')
    expect(loc('#section-nav')).not_to_be_visible()
    go('.side-close')
    expect(loc('.workspace[inert]')).to_have_count(0)
    page.keyboard.press('Control+k')
    query = loc('.finder input')
    expect(query).to_be_focused()
    query.fill('liveatc')
    expect(loc('.finder [role=option]')).to_have_count(0)
    query.fill('Montreal')
    page.keyboard.press('Enter')
    expect(loc('.ov-detail')).to_be_visible()
    expect(loc('dialog')).to_contain_text('CYUL')
    page.keyboard.press('Escape')
    go('.find-launch')
    query.fill('YYZ')
    go('.finder [role=option]')
    expect(loc('dialog')).to_contain_text('CYYZ')
    page.keyboard.press('Escape')
    go('[data-compare-hubs]')
    expect(loc('.dc-matrix')).to_be_visible()
    page.keyboard.press('Escape')
    go('.find-launch')
    query.fill('upmeet')
    go('.finder [role=option]')
    expect(loc('.up-panel input[type=password]')).to_be_visible()
    draft = loc('.web-draft textarea')
    draft.fill('Synthetic draft for this tab')
    go('.find-launch')
    query.fill('YVR')
    page.keyboard.press('Enter')
    expect(loc('.ov-detail')).to_be_visible()
    expect(loc('.ov-step b')).to_have_text('CYVR')
    go('.ov-step button:first-child')
    expect(loc('.ov-step b')).not_to_have_text('CYVR')
    page.keyboard.press('Escape')
    expect(draft).to_have_value('Synthetic draft for this tab')
    go('.find-launch')
    query.fill('NOTAM')
    go('.finder [role=option]')
    expect(loc('.nt-search input')).to_be_visible()
    go('.find-launch')
    query.fill('webinar')
    page.keyboard.press('Enter')
    expect(draft).to_have_value('Synthetic draft for this tab')
    go('.home-link')
    expect(loc('.ov')).to_be_visible()
    go('.sd-next-call')
    expect(loc('[data-planning-briefings]')).to_be_visible()
    assert not errors, errors
    print('PASS', width, fr, 'alert access, scope, finder, shortcuts, demand, webinar draft and next briefing')
    page.close()


with sync_playwright() as pw:
    browser = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.environ.get('CHROME_BIN', '/usr/bin/chromium'), args=['--no-sandbox'])
    for args in [(1440, 900, False, False), (1024, 768, True, True), (390, 844, False, True)]:
        verify(browser, *args)
    browser.close()
