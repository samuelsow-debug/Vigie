"""Usernames and PINs in the real app and server: set-up, a new person's first sign-in, the passcode stopped, removal.
Starts its own server (Vigie must be built). Usage: python3 e2e/accounts.py [port] [screenshot_dir]"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

PORT = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].isdigit() else '8799'
SHOTS = sys.argv[2] if len(sys.argv) > 2 else None
BASE = f'http://localhost:{PORT}'
CHROME = os.getenv('CHROME_BIN') or os.getenv('CHROME_PATH') or shutil.which('google-chrome') or shutil.which('chromium')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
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
PASS, ADMIN_PIN, OWN_PIN = 'test-only', '482915', '730264'


def session(browser, lang='en', phone=False):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844} if phone else {'width': 1180, 'height': 820}, service_workers='block')
    # the sign-in is real; no outside source is asked for
    ctx.route('**/api/**', lambda r: r.fallback() if urlsplit(r.request.url).path == '/api/auth' else answer(ctx, r))
    ctx.add_init_script("if(!localStorage.getItem('vigie.v1'))localStorage.setItem('vigie.v1', %s)" % json.dumps(json.dumps(
        {'version': 2, 'state': {'prefs': {'view': 'overview', 'airports': ['CYUL'], 'refreshSec': 0, 'lang': lang}}})))
    ctx.set_default_timeout(8000)
    page = ctx.new_page()
    page.on('pageerror', lambda e: print('PAGE ERROR', e))
    page.on('dialog', lambda d: d.accept())
    page.goto(BASE)
    return page


def answer(ctx, route):
    """401 or an empty feed, as the server's own guard decides for this browser."""
    r = ctx.request.get(f'{BASE}/api/auth')
    route.fulfill(json=FEEDS.get(urlsplit(route.request.url).path.split('/')[-1], {})) if r.json()['ok'] else route.fulfill(status=401, json={'auth': True})


def shot(page, name):
    if SHOTS:
        page.screenshot(path=os.path.join(SHOTS, f'{name}.png'))


def field(page, label):
    return page.get_by_label(label, exact=True)


def settings(page):
    page.keyboard.press('Escape')
    page.locator('.topbar button').first.click()
    page.locator('#sidebar button[title="Settings"]').click()
    account = page.locator('.set.account')
    expect(account).to_be_visible(timeout=15000)
    return account


def run(browser):
    boss = session(browser)
    gate = boss.locator('.drawer.auth')
    field(gate, 'Passcode').fill('wrong')
    gate.get_by_role('button', name='Sign in').click()
    expect(gate.get_by_role('alert')).to_contain_text('Invalid passcode')
    field(gate, 'Passcode').fill(PASS)
    gate.get_by_role('button', name='Sign in').click()
    expect(gate).to_have_count(0)

    acct = settings(boss)
    acct.get_by_text('Set up usernames and PINs').click()
    field(acct, 'Shared passcode').fill(PASS)
    field(acct, 'Username').fill('Chief')
    field(acct, 'New PIN').fill('123456')
    field(acct, 'New PIN again').fill('123456')
    shot(boss, 'setup')
    acct.get_by_role('button', name='Create the administrator').click()
    expect(acct.get_by_role('alert')).to_contain_text('too easy')
    field(acct, 'New PIN').fill(ADMIN_PIN)
    field(acct, 'New PIN again').fill(ADMIN_PIN)
    acct.get_by_role('button', name='Create the administrator').click()
    expect(acct.locator('.acct-me')).to_contain_text('Signed in as chief')

    field(acct, 'Username to add').fill('alex')
    acct.get_by_role('button', name='Add', exact=True).click()
    temp = acct.locator('.acct-temp strong').inner_text()
    assert len(temp) == 6 and temp.isdigit(), temp
    expect(acct.locator('[data-person=alex]')).to_contain_text('has not signed in yet')
    acct.scroll_into_view_if_needed()
    shot(boss, 'people')

    alex = session(browser, phone=True)
    gate = alex.locator('.drawer.auth')
    expect(field(gate, 'Username')).to_be_focused()
    expect(gate.get_by_text('Use the shared passcode')).to_be_visible()
    shot(alex, 'signin')
    field(gate, 'Username').fill('Alex')
    field(gate, 'PIN').fill(temp)
    alex.keyboard.press('Enter')
    expect(gate).to_contain_text('Welcome, alex')
    expect(field(gate, 'New PIN')).to_be_focused()
    field(gate, 'New PIN').fill(OWN_PIN)
    field(gate, 'New PIN again').fill('730265')
    alex.keyboard.press('Enter')
    expect(gate.get_by_role('alert')).to_contain_text('different')
    shot(alex, 'choose')
    field(gate, 'New PIN again').fill(OWN_PIN)
    alex.keyboard.press('Enter')
    expect(gate).to_have_count(0)
    alex.reload()
    expect(alex.locator('[data-hub=CYUL]')).to_be_visible(timeout=15000)
    expect(gate).to_have_count(0)

    acct.get_by_label('Also accept the shared passcode').click()
    expect(acct.get_by_label('Also accept the shared passcode')).not_to_be_checked()
    late = session(browser, lang='fr')
    gate = late.locator('.drawer.auth')
    expect(field(gate, 'Nom d’utilisateur')).to_be_visible()
    expect(gate.get_by_text('code d’accès commun')).to_have_count(0)
    shot(late, 'signin-fr')

    acct.get_by_role('button', name='Remove — alex').click()
    expect(acct.locator('[data-person=alex]')).to_have_count(0)
    alex.reload()
    expect(alex.locator('.drawer.auth')).to_be_visible(timeout=15000)

    acct.get_by_role('button', name='Sign out').click()
    expect(field(boss.locator('.drawer.auth'), 'Username')).to_be_visible(timeout=15000)
    print('PASS accounts: set-up, first sign-in, passcode stopped, removal, sign-out')


with tempfile.TemporaryDirectory() as tmp:
    env = {**os.environ, 'PORT': PORT, 'VIGIE_PASSCODE': PASS, 'VIGIE_ACCOUNTS_FILE': os.path.join(tmp, 'accounts.json')}
    server = subprocess.Popen(['node', '--import', 'tsx', 'server/dev-server.ts'], cwd=ROOT, env=env, start_new_session=True, stdout=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(f'{BASE}/api/auth', timeout=2).read()
                break
            except OSError:
                time.sleep(.2)
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
            run(browser)
            browser.close()
    finally:
        os.killpg(server.pid, signal.SIGTERM)
