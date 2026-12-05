"""Emails → Emergency (1.42): strip, occurrence form import, MAYDAY / minimum fuel / forced landing / crash wording,
emergency services and after-landing paragraph, email-app link. Invented data. Usage: python3 e2e/mail_emergency.py [base_url]"""
import json, sys, time, urllib.parse
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def page_for(lang='en', w=1440):
        ctx = b.new_context(viewport={'width': w, 'height': 1000})
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        st = {'state': {'prefs': {'demo': True, 'lang': lang, 'view': 'mail', 'mailTab': 'emer', 'mailGreeting': 'Hello', 'timeMode': 'utc'}}, 'version': 2}
        pg.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        pg.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
        return ctx, pg
    ctx, pg = page_for()
    body = lambda: pg.input_value('.mail-body')
    tabs = pg.locator('.panel-actions .seg button').all_inner_texts()
    check('Tab renamed "Emergency"', 'Emergency' in tabs and not any('Declared' in t for t in tabs), tabs)
    check('Strip with the declaration chip', pg.locator('[data-emer-strip] .emer-sev').inner_text() == 'EMERGENCY')
    check('Occurrence form import open on an empty draft', pg.locator('details.emer-import').get_attribute('open') is not None)
    pg.click('[data-emer-example]'); time.sleep(.4)
    msg = pg.inner_text('[data-emer-msg]')
    check('Example form read', 'fields read' in msg, msg)
    exp = ('Hello,\n\nTST924 (B789) MMUN–EGCC declared a MAYDAY at 0030Z due to a medical emergency involving a crew member. The aircraft diverted to CYHZ, '
           'landing without further incident at 0112Z. Emergency services were arranged by the airline. No operational impact.\n\nThe ODM was notified. AVOPs advised.')
    check('Email from the pasted form: MAYDAY, diversion, landing, airline EMS, ODM', body() == exp, body())
    check('Strip: MAYDAY, callsign, type, route → diversion', ' '.join(pg.inner_text('[data-emer-strip]').split()) == 'MAYDAY TST924 B789 MMUN–EGCC → CYHZ', ' '.join(pg.inner_text('[data-emer-strip]').split()))
    check('Subject: callsign, declaration, route', pg.inner_text('.mail-subj output') == 'TST924 MAYDAY MMUN–EGCC')
    occ = pg.inner_text('[data-emer-occ]')
    check('Unused form fields kept for reference (FIR, phase, other details)', 'Moncton' in occ and 'Enroute' in occ and 'sick crew member' in occ)
    # after-landing paragraph and services chips
    pg.click('.mail-chips button:has-text("taxied under its own power to the gate")  >> nth=0'); time.sleep(.2)
    check('After-landing chip → a paragraph of its own', '\n\nThe aircraft taxied under its own power to the gate.\n\n' in body(), body()[-200:])
    # MAYDAY → minimum fuel, forced landing
    pg.click('.mail-form .seg button:text-is("Minimum fuel, then emergency")'); time.sleep(.1)
    pg.click('.mail-form .seg button:text-is("Forced landing")'); pg.fill('#mail-loc', 'in a field near CYHZ'); time.sleep(.2)
    check('Minimum fuel, forced landing with its place', 'advised of minimum fuel and shortly after declared an emergency at 0030Z due to a medical emergency involving a crew member. The flight crew performed a forced landing in a field near CYHZ at 0112Z.' in body(), body()[:400])
    check('Forced landing: no runway field', pg.locator('#mail-rwy').count() == 0)
    # crash
    pg.click('.mail-form .seg button:text-is("Crash")'); time.sleep(.2)
    pg.fill('#mail-loc', 'short of RWY 23 at CYHZ'); time.sleep(.2)
    b2 = body()
    check('Crash: no cause asserted, where the aircraft came to rest, no landing time', 'reported a medical emergency involving a crew member and was involved in a crash at 0030Z. The aircraft came to rest short of RWY 23 at CYHZ.' in b2 and '0112Z' not in b2, b2[:400])
    check('Crash: no landing time field, strip in dark red class', pg.locator('#mail-land').count() == 0 and 'd-crash' in pg.get_attribute('[data-emer-strip]', 'class'))
    # back to emergency, return
    pg.click('.mail-form .seg button:text-is("Emergency")'); time.sleep(.1)
    check('Leaving crash restores the outcome chosen before (forced landing)', pg.locator('#mail-loc').count() == 1 and 'performed a forced landing' in body())
    # notified + mailto
    pg.click('.mail-form .seg button:text-is("Return to origin")'); time.sleep(.1)
    pg.click('.mail-chips button:has-text("Airport authority")'); time.sleep(.1)
    check('Airport authority of the landing airport', 'The ODM and the MMUN airport authority were notified.' in body(), body()[-160:])
    pg.fill('#mail-to', 'ops@example.com; noc@example.com'); time.sleep(.2)
    href = pg.get_attribute('[data-emer-mailto]', 'href')
    q = urllib.parse.parse_qs(href.split('?', 1)[1])
    check('Open in the email app: recipients, subject and the email text', href.startswith('mailto:ops@example.com,noc@example.com?') and q['subject'][0] == pg.inner_text('.mail-subj output') and q['body'][0] == body(), href[:120])
    # hand edit kept, then rebuilt
    pg.fill('.mail-body', 'edited'); pg.fill('#mail-cs', 'TST925'); time.sleep(.2)
    check('Hand edit kept while the form changes', body() == 'edited')
    pg.click('button:has-text("Rebuild from the form")'); time.sleep(.2)
    check('Rebuild', body().startswith('Hello,\n\nTST925 (B789)'))
    pg.reload(wait_until='networkidle'); time.sleep(1)
    check('Draft kept after reload (with the reference fields)', pg.input_value('#mail-cs') == 'TST925' and pg.locator('[data-emer-occ]').count() == 1)
    ctx.close()
    # French + phone
    ctx, pg = page_for('fr', 390)
    check('French: tab "Urgence", import title', 'Urgence' in pg.locator('.panel-actions .seg').inner_text() and 'Coller le formulaire' in pg.inner_text('details.emer-import summary'))
    pg.click('[data-emer-example]'); time.sleep(.3)
    check('Phone 390 px: no sideways scroll', pg.evaluate('document.documentElement.scrollWidth') <= 390, pg.evaluate('document.documentElement.scrollWidth'))
    pg.screenshot(path='/tmp/shots/emer_phone.png', full_page=True)
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
