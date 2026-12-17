"""A first visit (1.61), with invented local answers only: the device's language, nothing called out of date before the
first answer, one chip for a data problem shared by many airports, and explanations readable under a finger.
Usage: python3 e2e/first_visit.py [base_url]
"""
import json
import os
import shutil
import sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
CHROME = os.getenv('CHROME_BIN') or os.getenv('CHROME_PATH') or shutil.which('google-chrome') or shutil.which('chromium')
QUIET = {'health': {'auth': False, 'atis': {}, 'warnings': []}, 'tiers': {'configured': False}, 'wms-times': {'layers': []},
         'demand': {'airports': {}, 'coverage': []}, 'outlook': {'wx': {}, 'city': {}, 'sources': []}}
results = []


def check(name, ok, detail=''):
    results.append(bool(ok))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  — {detail}'))


def page_for(browser, held=None, **ctx):
    """A fresh browser (nothing stored). With `held`, the weather, ATIS and NOTAM requests wait in it until released."""
    context = browser.new_context(**({'viewport': {'width': 1366, 'height': 1024}} | ctx))
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def answer(route):
        key = urlsplit(route.request.url).path.split('/')[-1]
        if key == 'auth':
            return route.fulfill(status=200, content_type='application/json', body='{"required":false,"ok":true}')
        if key in ('wx', 'atis', 'notam'):
            if held is not None:
                held.append(route)
                return None
            return route.fulfill(status=500, content_type='application/json', body='{"error":"invented failure"}')
        return route.fulfill(status=200, content_type='application/json', body=json.dumps(QUIET.get(key, {})))
    page.route('**/api/**', answer)
    page.goto(BASE, wait_until='domcontentloaded')
    page.wait_for_timeout(1500)
    return context, page, errors


def hold(page, locator, ms=650):
    """Touch and hold: the pointer events a finger makes, without lifting it."""
    box = locator.bounding_box()
    init = {'pointerType': 'touch', 'pointerId': 7, 'isPrimary': True, 'bubbles': True, 'cancelable': True,
            'clientX': box['x'] + box['width'] / 2, 'clientY': box['y'] + box['height'] / 2}
    locator.dispatch_event('pointerdown', init)
    page.wait_for_timeout(ms)
    return init


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--disable-background-networking', '--disable-sync', '--disable-component-update'])

    # 1. the language of the device, until the user chooses
    for locale, lang, first in (('fr-CA', 'fr', 'Pistes et NOTAM'), ('en-CA', 'en', 'Runways & NOTAMs'), ('es-MX', 'en', 'Runways & NOTAMs')):
        context, page, errors = page_for(browser, locale=locale)
        check('First visit opens the national overview', page.locator('.view-overview').count() == 1)
        page.keyboard.press('1')
        page.wait_for_selector('#runways')
        nav = page.locator('nav.nav button').first.inner_text()
        check(f'First visit on a device set to {locale}: the page is in {"French" if lang == "fr" else "English"}',
              page.evaluate('document.documentElement.lang') == lang and first in nav and not errors, (nav, errors))
        if locale == 'fr-CA':
            page.get_by_text('EN', exact=True).first.click()
            page.wait_for_timeout(400)
            page.reload(wait_until='domcontentloaded')
            page.wait_for_timeout(1200)
            check('…and a language chosen by hand is kept on the next visit, whatever the device says',
                  page.evaluate('document.documentElement.lang') == 'en' and 'Runways & NOTAMs' in page.locator('nav.nav button').first.inner_text())
        context.close()

    # 2. before the first answer: loading, not out of date; 7. then a failure of everything: one chip, not eleven
    held = []
    context, page, errors = page_for(browser, held=held, locale='en-CA')
    page.keyboard.press('1')
    page.wait_for_selector('#runways')
    body = page.locator('main').inner_text()
    cards = page.locator('[data-rw-pending]')
    check('Before the first answer no airport is called STALE and nothing needs attention yet',
          page.locator('.att-chip').count() == 0 and 'STALE' not in body and len(held) >= 3, (page.locator('.att-chip').count(), len(held)))
    check('…each card says it is loading', cards.count() == 11 and cards.first.inner_text() == 'loading…' and 'no arrival ATIS' not in body, cards.count())
    for route in held:
        route.fulfill(status=500, content_type='application/json', body='{"error":"invented failure"}')
    page.wait_for_timeout(1500)
    group = page.locator('[data-att-group="STALE"]')
    singles = page.locator('.att-chip:not(.group)')
    check('Everything fails: one chip says STALE for the 11 airports, instead of one chip each',
          group.count() == 1 and '11 airports' in group.inner_text() and 'STALE' in group.inner_text() and singles.count() == 0 and page.locator('[data-rw-pending]').count() == 0,
          (group.count(), singles.count(), page.locator('.att-strip').inner_text() if page.locator('.att-strip').count() else ''))
    check('…its tooltip names the airports', 'CYUL' in (group.get_attribute('title') or '') and 'CYLW' in (group.get_attribute('title') or ''))
    group.click()
    page.wait_for_timeout(300)
    check('…and it opens on demand into the eleven chips, then closes again',
          group.get_attribute('aria-expanded') == 'true' and singles.count() == 11, singles.count())
    group.click()
    page.wait_for_timeout(300)
    check('…closed again: one chip', group.get_attribute('aria-expanded') == 'false' and singles.count() == 0, singles.count())
    legend = page.locator('[data-scope-legend]').inner_text()
    check('The airport list says what its dots mean', all(w in legend for w in ('VFR', 'MVFR', 'IFR', 'LIFR', 'to watch', 'critical')), legend)
    check('With a mouse and a keyboard: the shortcut numbers show, the touch hint does not',
          page.locator('.nav-key').first.is_visible() and not page.locator('[data-touch-hint]').is_visible())
    weather = page.locator('nav.nav button').nth(1)
    init = hold(page, weather) | {'pointerType': 'mouse'}
    page.locator('nav.nav button').nth(2).dispatch_event('pointerdown', init)
    page.wait_for_timeout(650)
    check('…and holding a mouse button down shows no bubble (the mouse has its own tooltips)', page.locator('.touch-tip').count() == 0)
    check('No page error', not errors, errors)
    context.close()

    # 5 and 6. a touch-only screen (tablet upright)
    context, page, errors = page_for(browser, locale='en-CA', viewport={'width': 1024, 'height': 1366}, has_touch=True, is_mobile=True)
    page.keyboard.press('1')
    page.wait_for_selector('#runways')
    def menu():
        # (at this width the side menu may be folded away: open it as a user would)
        if not page.locator('nav.nav button').first.is_visible():
            page.get_by_role('button', name='Menu').first.tap()
            page.wait_for_timeout(400)
    menu()
    check('Touch-only screen: the shortcut numbers of the menu are hidden and the hint about touching and holding shows',
          page.locator('.nav-key').count() == 8 and not page.locator('.nav-key').first.is_visible() and page.locator('[data-touch-hint]').is_visible()
          and 'Touch and hold' in page.locator('[data-touch-hint]').inner_text())
    weather = page.locator('nav.nav button').nth(1)
    title = weather.get_attribute('title')
    init = hold(page, weather)
    tip = page.locator('.touch-tip')
    shown = tip.count() == 1 and tip.inner_text() == title
    box = tip.bounding_box() if tip.count() else None
    check('Touching and holding a button shows its explanation in a bubble, inside the screen',
          shown and box and box['x'] >= 0 and box['x'] + box['width'] <= 1024 and box['y'] >= 0, (title, tip.count(), box))
    weather.dispatch_event('pointerup', init)
    weather.dispatch_event('click', {'bubbles': True, 'cancelable': True})
    page.wait_for_timeout(300)
    check('…and lifting the finger does not press the button: the section has not changed', page.locator('nav.nav button').first.get_attribute('aria-current') == 'page')
    weather.tap()
    page.wait_for_timeout(600)
    check('…a plain tap still does: the section changes and the bubble is gone',
          weather.get_attribute('aria-current') == 'page' and page.locator('.touch-tip').count() == 0)
    menu()
    grip = page.locator('.sc-grip').first
    hold(page, grip)
    check('The reorder grip, which is dragged by touching and holding, shows no bubble', page.locator('.touch-tip').count() == 0)
    check('No page error on the touch screen', not errors, errors)
    context.close()
    browser.close()

print(f'{sum(results)}/{len(results)} passed')
sys.exit(0 if all(results) else 1)
