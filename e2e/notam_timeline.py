"""NOTAM restriction timeline (AeroBrief-style): one row per notice, pannable range, ‹ Today ›, range select,
custom dates, source banner, legend. Demo data; the browser clock is fixed at 2026-12-01 02:54Z.
Usage: python3 e2e/notam_timeline.py [base_url]"""
import json, os, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
NOW = '2026-12-01T02:54:00Z'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def open_page(b, now=NOW, vw=1366, vh=1024, alerts=None, **prefs):
    ctx = b.new_context(viewport={'width': vw, 'height': vh})
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.clock.set_fixed_time(now)
    st = {'state': {'prefs': {'demo': True, 'lang': 'en', 'theme': 'dark', 'view': 'notams', 'timeMode': 'utc', **prefs}, 'alerts': alerts or []}, 'version': 2}
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
    return page, errs

def label(page): return page.locator('#notams .tl-range').inner_text()
def count(page): return int(page.locator('#notams .tl-count').inner_text())
def prefs(page): return page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs")
def row(page, nid): return page.locator(f'.tl-nrow[data-id="{nid}"]')
def scroll_by_hours(page, h):
    page.evaluate("""(h) => { const sc = document.querySelector('.tl-scroll'); const lw = parseFloat(getComputedStyle(sc).getPropertyValue('--lw'));
      const span = JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.notamWindow === 'tt' ? 48 : 48; sc.scrollLeft += (sc.clientWidth - lw) / span * h; }""", h)
    time.sleep(.6)
# distance between a day name's centre and the centre of the on-screen part of its day (px)
CENTRED = """(name) => { const sc = document.querySelector('.tl-scroll'), lw = parseFloat(getComputedStyle(sc).getPropertyValue('--lw'));
  const r = sc.getBoundingClientRect(), d = [...document.querySelectorAll('.tl-day')].find(e => e.innerText.startsWith(name)); if (!d) return null;
  const b = d.getBoundingClientRect(), a0 = Math.max(b.left, r.left + lw), a1 = Math.min(b.right, r.left + sc.clientWidth);
  const t = d.querySelector('.dt').getBoundingClientRect(); return (t.left + t.right) / 2 - (a0 + a1) / 2; }"""
SCROLLER_X = """(sel) => { const sc = document.querySelector('.tl-scroll'); const lw = parseFloat(getComputedStyle(sc).getPropertyValue('--lw'));
  const el = document.querySelector(sel); return el ? el.getBoundingClientRect().left - sc.getBoundingClientRect().left - lw : null; }"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    page, errs = open_page(b)

    # ---- header
    check('Header: range label like AeroBrief (from — to (+n days) · zone · range)', label(page) == '00:00Z — 00:00Z (+2 days) · UTC · Today + tomorrow', label(page))
    check('Count badge = notices in the visible range (16 with default filters)', count(page) == 16, count(page))
    opts = page.locator('.tl-select option').all_inner_texts()
    check('Range select: Today + tomorrow, Next 6 h, Next 12 h, 24 h, 48 h, 72 h, 7 days, Custom', opts == ['Today + tomorrow', 'Next 6 hours', 'Next 12 hours', '24 hours', '48 hours', '72 hours', '7 days', 'Custom'], opts)
    check('‹ Today › stepping and a date button', page.locator('.tl-nav button[aria-label^="Earlier"]').count() == 1 and page.locator('.tl-nav button:has-text("Today")').count() == 1 and page.locator('.tl-nav button[aria-label^="Later"]').count() == 1 and page.locator('.tl-cal').count() == 1)

    # ---- rows: one per notice, id + tags + two lines of text
    check('One row per NOTAM', page.locator('.tl-nrow').count() == 16, page.locator('.tl-nrow').count())
    cyul = page.locator('.tl-group[data-g="CYUL"] .tl-nrow')
    ids = [cyul.nth(i).get_attribute('data-id') for i in range(cyul.count())]
    check('Airport rows ordered runway closures first, nearby aerodromes last', ids == ['E7504/26', 'E7499/26', 'E7441/26', 'E7512/26', 'E7511/26', 'Q1201/26'], ids)
    r = row(page, 'E7504/26')
    check('Row label shows the NOTAM id and its text', 'E7504/26' in r.locator('.nl-id').inner_text() and 'RWY 06R/24L CLSD' in r.locator('.nl-txt').inner_text())
    clamp = page.evaluate("getComputedStyle(document.querySelector('.nl-txt')).webkitLineClamp")
    check('Row text is clamped to two lines', clamp == '2', clamp)
    check('Tags: EST, PERM, AREA + location, undecoded schedule', row(page, 'A5120/26').locator('.ntag.est').inner_text() == 'EST' and row(page, 'C4410/26').locator('.ntag').inner_text() == 'PERM'
          and row(page, 'Q1201/26').locator('.ntag').inner_text() == 'AREA CYQB' and row(page, 'H3101/26').locator('.ntag.warn').inner_text() == 'D) ?')
    check('Status dot: in effect now (filled) vs later (hollow)', row(page, 'A5161/26').locator('.nl-st.on').count() == 1 and row(page, 'E7504/26').locator('.nl-st.on').count() == 0)
    check('FIR-wide notice listed once in the FIR group', page.locator('.tl-group[data-g="FIR"] .tl-nrow[data-id="H6790/26"]').count() == 1 and page.locator('.tl-nrow[data-id="H6790/26"]').count() == 1)
    gh = page.locator('.tl-group[data-g="CYUL"] .tl-glabel').inner_text().replace('\n', ' ')
    check('Airport header: big code, city, "N NOTAMs"', 'CYUL' in gh and 'Montréal' in gh and '6 NOTAMs' in gh, gh)

    # ---- bars
    bands = r.locator('.band')
    check('Daily schedule drawn as separate segments (E7504: 3 periods on the canvas)', bands.count() == 3, bands.count())
    check('Runway closure bars carry start / end times with relative day', bands.nth(0).locator('.bts').inner_text() == '05:00Z' and bands.nth(0).locator('.bte').inner_text() == '11:00Z'
          and bands.nth(1).locator('.bts').inner_text() == '05:00Z (+1 day)' and bands.nth(1).locator('.bte').inner_text() == '11:00Z (+1 day)')
    check('Bar carries the notice text', 'RWY 06R/24L CLSD' in bands.nth(0).locator('.bt').inner_text())
    bg = page.evaluate("getComputedStyle(document.querySelector('.tl-nrow[data-id=\"A5120/26\"] .band')).backgroundImage")
    check('Estimated end (EST) bars are hatched', 'repeating-linear-gradient' in bg, bg[:60])
    ol = page.evaluate("getComputedStyle(document.querySelector('.tl-nrow[data-id=\"H3101/26\"] .band')).outlineStyle")
    check('Undecoded schedule bars are dashed', ol == 'dashed', ol)
    cols = page.evaluate("""['RWY_CLOSURE','TWY','NAV','PROC','AIRSPACE'].map(c => { const el = document.querySelector('.tl-nrow .band.cat-' + c); return el ? getComputedStyle(el).backgroundColor : null; })""")
    check('Category colours: red closures, brown taxiways, blue navaids, green procedures, gold airspace', cols == ['rgb(199, 54, 54)', 'rgb(154, 91, 19)', 'rgb(53, 103, 184)', 'rgb(47, 125, 80)', 'rgb(209, 169, 46)'], cols)

    # ---- axis
    days = page.locator('.tl-day').all_inner_texts()
    check('Day bands: TODAY / TOMORROW / +N DAYS with the date', any(d.startswith('TODAY') and 'DEC 01' in d for d in days) and any(d.startswith('TOMORROW') for d in days) and any(d.startswith('+2 DAYS') for d in days), days[:4])
    x = page.evaluate(CENTRED, 'TODAY')
    check('Day names centred in their day section', x is not None and abs(x) <= 3, x)
    alts = page.evaluate("[...document.querySelectorAll('.tl-day')].map(e => e.classList.contains('alt'))")
    bands = page.evaluate("[...document.querySelectorAll('.tl-grid .dband')].map(e => [parseFloat(e.style.left), parseFloat(e.style.width)])")
    days_x = page.evaluate("[...document.querySelectorAll('.tl-day')].map(e => [parseFloat(e.style.left), parseFloat(e.style.width)])")
    check('Every other day shaded, header and rows alike', len(alts) > 3 and all(alts[i] != alts[i + 1] for i in range(len(alts) - 1)) and bands == [d for d, a in zip(days_x, alts) if a], (alts[:4], len(bands)))
    bg = page.evaluate("getComputedStyle(document.querySelector('.tl-grid .dband')).backgroundColor")
    check('Shading is a see-through tint (rows stay readable over it)', bg.startswith('color(srgb') or bg.startswith('rgba'), bg)
    check('Red NOW line with a NOW tag', page.locator('.tl-now').count() == 1 and page.locator('.tl-nowtag').inner_text() == 'NOW')
    mids = page.evaluate("""(() => { const xs = [...document.querySelectorAll('.tl-grid .mid')].map(e => parseFloat(e.style.left)).sort((a, b) => a - b); return xs[1] - xs[0]; })()""")
    tw = page.evaluate("(() => { const sc = document.querySelector('.tl-scroll'); return sc.clientWidth - parseFloat(getComputedStyle(sc).getPropertyValue('--lw')); })()")
    check('Bold midnight dividers; the visible track holds exactly the chosen range (48 h)', abs(mids - tw / 2) < 1.5, f'{mids:.1f} vs {tw / 2:.1f}')
    page.evaluate("document.querySelector('.tl-scroll').scrollTop = 0")

    # ---- pan
    scroll_by_hours(page, 36)
    check('Swiping later: the range label follows and the select shows Custom', re.match(r'^1[12]:\d\dZ \(\+1 day\) — 1[12]:\d\dZ \(\+3 days\) · UTC · Custom$', label(page)) is not None and page.locator('.tl-select').input_value() == 'custom', label(page))
    check('…rows and count follow the visible range (Q1201, today only, drops out)', row(page, 'Q1201/26').count() == 0 and count(page) < 13, count(page))
    x = page.evaluate(SCROLLER_X, '.tl-nrow[data-id="E7441/26"] .band .bt')
    check('Text of a bar that began earlier stays readable at the left edge', x is not None and 0 <= x <= 20, x)
    x = page.evaluate(CENTRED, 'TOMORROW')
    check('Day name centred in the part of its day that is on screen (after a pan)', x is not None and abs(x) <= 3, x)
    page.locator('.tl-nav button[aria-label^="Later"]').click(); time.sleep(.5)
    check('› steps one range later', re.match(r'^.*\(\+3 days\) — .*\(\+5 days\) · UTC · Custom$', label(page)) is not None, label(page))
    page.locator('.tl-nav button[aria-label^="Earlier"]').click(); time.sleep(.5)
    check('‹ steps one range earlier', re.match(r'^.*\(\+1 day\) — .*\(\+3 days\)', label(page)) is not None, label(page))
    page.locator('.tl-nav button:has-text("Today")').click(); time.sleep(.5)
    check('Today returns to the preset', label(page) == '00:00Z — 00:00Z (+2 days) · UTC · Today + tomorrow' and page.locator('.tl-select').input_value() == 'tt' and count(page) == 16)

    # ---- range presets
    page.locator('.tl-select').select_option('6h'); time.sleep(.5)
    check('Next 6 hours', label(page) == '02:00Z — 08:00Z · UTC · Next 6 hours' and prefs(page)['notamWindow'] == '6h', label(page))
    x = page.evaluate(CENTRED, 'TODAY')
    check('…today’s name centred in the 6 hours on screen, though the day began hours earlier', x is not None and abs(x) <= 3, x)
    page.locator('.tl-select').select_option('12h'); time.sleep(.4)
    check('Next 12 hours', label(page) == '02:00Z — 14:00Z · UTC · Next 12 hours', label(page))
    page.locator('.tl-select').select_option('7d'); time.sleep(.4)
    check('7 days', label(page) == '00:00Z — 00:00Z (+7 days) · UTC · 7 days', label(page))

    # ---- custom dates
    page.locator('.tl-cal').click(); time.sleep(.3)
    form = page.locator('.tl-custom')
    check('Date button opens From / To', form.count() == 1 and form.locator('input[type="datetime-local"]').count() == 2)
    form.locator('input').nth(0).fill('2026-12-04T06:00'); form.locator('input').nth(1).fill('2026-12-03T18:00'); time.sleep(.2)
    check('End before start is refused', form.locator('button[type="submit"]').is_disabled() and 'end must be after' in form.inner_text())
    form.locator('input').nth(0).fill('2026-12-03T06:00'); form.locator('input').nth(1).fill('2026-12-04T18:00'); time.sleep(.2)
    form.locator('button[type="submit"]').click(); time.sleep(.5)
    pf = prefs(page)
    check('Custom range applied and remembered', label(page) == '06:00Z (+2 days) — 18:00Z (+3 days) · UTC · Custom' and pf['notamWindow'] == 'custom' and pf['notamSpanH'] == 36 and page.locator('.tl-custom').count() == 0, label(page))
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('After reload a custom range keeps its length from the current hour', label(page) == '02:00Z — 14:00Z (+1 day) · UTC · Custom', label(page))
    page.locator('.tl-select').select_option('tt'); time.sleep(.4)

    # ---- source banner, legend
    src = page.locator('.tl-src').inner_text()
    check('Source banner: source, last check, refresh cadence; demo clearly labelled', 'DEMO — fixture notices, not live' in src and 'Source checked 02:54Z' in src and 'Refresh every 2 min' in src, src.replace('\n', ' · '))
    foot = page.locator('.tl-foot').inner_text()
    check('Legend: current time, midnight dividers, EST hatch, past ends hidden, tap for original, swipe hint', all(k in foot for k in ['Current time', 'bold dividers = midnight', 'hatched = estimated end', 'Past end times hidden', 'Tap a row for the original NOTAM', 'Swipe left for later, right for earlier']), foot.replace('\n', ' · '))

    # ---- open the original NOTAM
    row(page, 'E7499/26').locator('.tl-nlabel').click(); time.sleep(.3)
    d = page.locator('.drawer').inner_text()
    check('Tapping a row opens the original NOTAM', 'E7499/26' in d and 'TWY B BTN TWY A AND TWY C CLSD' in d)
    page.keyboard.press('Escape'); time.sleep(.2)
    row(page, 'A5133/26').locator('.band').first.focus(); page.keyboard.press('Enter'); time.sleep(.3)
    check('A bar opens it from the keyboard too', 'A5133/26' in page.locator('.drawer').inner_text())
    page.keyboard.press('Escape'); time.sleep(.2)

    # ---- mouse drag pans and does not open a notice
    page.locator('.tl-scroll').scroll_into_view_if_needed()
    box = row(page, 'E7441/26').locator('.band').bounding_box()
    sc = page.locator('.tl-scroll').bounding_box()
    # A long band starts outside the visible range; use its visible track, not a fixed offset from that start.
    drag_x = sc['x'] + sc['width'] - 50
    page.mouse.move(drag_x, box['y'] + 10); page.mouse.down(); page.mouse.move(drag_x - 200, box['y'] + 10, steps=6); page.mouse.move(drag_x - 350, box['y'] + 10, steps=6); page.mouse.up(); time.sleep(.6)
    check('Mouse drag pans the timeline without opening a notice', 'Custom' in label(page) and page.locator('.drawer').count() == 0, label(page))
    page.locator('.tl-nav button:has-text("Today")').click(); time.sleep(.4)

    # ---- compact mode kept as an option
    page.get_by_role('radiogroup', name='Rows').get_by_role('radio', name='Compact').click(); time.sleep(.4)
    check('Compact option packs rows by category (previous layout)', page.locator('.tl-nrow').count() == 0 and page.locator('.tl-row').count() >= 8 and prefs(page)['notamRows'] == 'compact')
    page.get_by_role('radiogroup', name='Rows').get_by_role('radio', name='NOTAM rows').click(); time.sleep(.4)
    check('…and back to one row per NOTAM', page.locator('.tl-nrow').count() == 16)
    check('No page errors', not errs, errs[:3])

    # ---- past end times hidden (13:00Z: E7504's first period and Q1201 are over)
    page2, errs2 = open_page(b, now='2026-12-01T13:00:00Z')
    check('Past end times hidden: finished periods disappear, notices with later periods keep their row', row(page2, 'Q1201/26').count() == 0 and row(page2, 'E7504/26').locator('.band').count() == 2, row(page2, 'E7504/26').locator('.band').count())

    # ---- runway notices no longer returned
    al = [{'id': 'notam-removed:E7000/26', 'kind': 'notam-removed', 'icao': 'CYUL', 'at': NOW, 'title': '', 'notamId': 'E7000/26'}]
    page3, errs3 = open_page(b, alerts=al)
    src = page3.locator('.tl-src').inner_text()
    check('Banner flags runway notices no longer returned', '1 runway notice(s) no longer returned — review required.' in src, src.replace('\n', ' · '))
    page3.locator('.tl-src button:has-text("Review")').click(); time.sleep(.3)
    check('…and Review opens the alerts', 'E7000/26' in page3.locator('body').inner_text())

    # ---- French and local time
    page4, _ = open_page(b, lang='fr')
    check('French labels', label(page4) == "00:00Z — 00:00Z (+2 jours) · UTC · Aujourd'hui + demain" and page4.locator('.tl-select option').first.inner_text() == "Aujourd'hui + demain", label(page4))
    page5, _ = open_page(b, timeMode='local', homeTz='America/Toronto')
    check('Local time: the range runs on the home zone (21:54 EST on 30 Nov → today is 30 Nov)', label(page5) == '00:00 — 00:00 (+2 days) · EST · Today + tomorrow', label(page5))

    # ---- iPad portrait and phone
    page6, errs6 = open_page(b, vw=820, vh=1180)
    lw = page6.evaluate("parseFloat(getComputedStyle(document.querySelector('.tl-scroll')).getPropertyValue('--lw'))")
    check('iPad portrait keeps the wide label column', lw == 264 and page6.locator('.tl-nrow').count() == 16 and not errs6, lw)
    page7, errs7 = open_page(b, vw=390, vh=844)
    lw = page7.evaluate("parseFloat(getComputedStyle(document.querySelector('.tl-scroll')).getPropertyValue('--lw'))")
    check('Phone uses a narrower label column', lw == 172 and not errs7, lw)
    page.screenshot(path='/tmp/notam_timeline.png')
    b.close()

print(f"\n{sum(ok for _, ok in res)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
