"""Check feed restart and manual bulletin isolation using invented local API responses only.
Usage: python3 e2e/refresh_auth.py [base_url]
"""
import json
import os
import shutil
import sys
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
CHROME = os.getenv('CHROME_BIN') or os.getenv('CHROME_PATH') or shutil.which('google-chrome') or shutil.which('chromium')
FEEDS = {
    'wx': {'stations': {}, 'sources': []},
    'atis': {'stations': {'CYUL': {'bulletins': [], 'errors': {}, 'notes': {}}}, 'sources': []},
    'notam': {'notams': [], 'removed': {'expired': [], 'cancelled': [], 'replaced': []},
              'rsc': {}, 'perSite': {'CYUL': {'ok': True}}, 'parseErrors': []},
    'outlook': {'wx': {}, 'city': {}, 'sources': []},
    'demand': {'airports': {'CYUL': {'ok': False, 'covered': False}}, 'coverage': []},
    'health': {'auth': True, 'atis': {}, 'warnings': []},
    'tiers': {'configured': False},
}


def check(browser, view, demo=False):
    page = browser.new_page(viewport={'width': 1180, 'height': 820}, has_touch=True)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    unlocked = False
    received = set()

    def answer(route):
        nonlocal unlocked
        key = urlsplit(route.request.url).path.split('/')[-1]
        if key == 'auth':
            unlocked = unlocked or route.request.method == 'POST'
            route.fulfill(json={'required': True, 'ok': unlocked})
        elif not unlocked:
            route.fulfill(status=401, json={'auth': True})
        else:
            received.add(key)
            route.fulfill(json=FEEDS.get(key, {}))

    page.route('**/api/**', answer)
    state = {'version': 2, 'state': {'prefs': {'demo': demo, 'view': view, 'airports': ['CYUL'], 'refreshSec': 0}}}
    if demo:
        state['state']['manualAtis'] = [{'icao': 'CYUL', 'text': 'CYUL ARR ATIS K 1000Z. LDG RWY 06L.',
                                       'pastedAt': '2026-12-01T10:02:00.000Z'}]
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))})")
    page.goto(BASE)
    if demo:
        expect(page.locator('.refresh[data-feed-state="ok"]')).to_be_visible(timeout=15000)
        page.locator('#rw-CYUL button:has-text("ATIS & details")').click()
        expect(page.get_by_text('Previous entry excluded.', exact=False)).to_be_visible()
        expect(page.locator('textarea.paste')).to_have_value('')
        page.locator('textarea.paste').fill('CYUL ARR ATIS J 1100Z. LDG RWY 24R.')
        page.locator('#rw-CYUL button:has-text("Use bulletin")').click()
        page.locator('.demo-banner button').click()

    page.locator('.auth input').fill('test-only')
    page.locator('.auth button[type="submit"]').click()
    expect(page.locator('.refresh[data-feed-state="ok"]')).to_be_visible(timeout=15000)
    if view == 'outlook':
        expect(page.locator('.ol-card')).to_have_count(4, timeout=15000)
    elif view == 'overview':
        expect(page.locator('[data-hub=CYUL]')).to_contain_text('Unavailable')
    else:
        expect(page.locator('textarea.paste')).to_have_value('')
        expect(page.locator('#rw-CYUL .rwc-atis')).to_contain_text('no arrival ATIS')
    page.wait_for_load_state('networkidle')
    required = {'wx', 'atis', 'notam', 'demand', 'health'} | ({'outlook'} if view == 'outlook' else {'tiers'})
    assert required <= received, (required, received)
    assert not errors, errors
    print('PASS', view, 'after unlock', sorted(received), 'demo isolation' if demo else '')
    page.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    check(browser, 'overview')
    check(browser, 'outlook')
    check(browser, 'ops', demo=True)
    browser.close()
