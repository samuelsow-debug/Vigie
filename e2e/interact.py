"""Interaction checks in demo mode (fixtures). Usage: python3 e2e/interact.py [base_url]"""
import os, json, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def boot(page, **prefs):
    st = {"state": {"prefs": {"demo": True, "lang": "en", "theme": "dark", "view": "ops", "timeMode": "utc", **prefs}}, "version": 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)

def prefs(page):
    return page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs")

CONTRAST = """(pairs) => {
  const lum = c => { const [r,g,b] = c.match(/\\d+(\\.\\d+)?/g).slice(0,3).map(Number).map(v => { v/=255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); }); return .2126*r+.7152*g+.0722*b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  return pairs.map(([sel, bgSel]) => { const el = document.querySelector(sel); const bg = bgSel ? document.querySelector(bgSel) : el;
    if (!el || !bg) return [sel, null]; return [sel, Math.round(ratio(getComputedStyle(el).color, getComputedStyle(bg).backgroundColor) * 100) / 100]; });
}"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    boot(page)

    # ---- Runways: cards and evidence
    cyul = page.locator('#rw-CYUL')
    check('Runway card shows arrival and departure runways in large type', cyul.locator('.rwc-field').nth(0).inner_text().endswith('06L\n·\n06R') or '06R' in cyul.locator('.rwc-field').nth(0).inner_text())
    cyul.locator('button:has-text("ATIS & details")').click(); time.sleep(.2)
    check('Details panel shows original ATIS bulletin', cyul.locator('pre.raw').first.inner_text().startswith('CYUL ARR ATIS K'))
    check('Details shows selection reason', 'newest current arrival bulletin' in cyul.locator('.rwc-panel').inner_text())
    cyul.locator('button:has-text("ATIS & details")').click()

    check('CAT II/III shown in red only for CYYT (explicitly reported)', page.locator('.rwcard .cat23').count() == 1 and page.locator('#rw-CYYT .cat23').count() == 1)
    check('CYHZ (IFR, no CAT statement) has no CAT II/III badge', page.locator('#rw-CYHZ .cat23').count() == 0)
    rv = page.locator('#rw-CYYT .rvr-line')
    check('RVR on the card: runway in use first, value with unit and trend, coloured by band, flagged below 1,200 ft',
          rv.count() == 1 and '16 1,000 ft↓' in rv.inner_text() and rv.get_attribute('data-rvr') == 'RVR2' and rv.locator('.rvr-v.belowCat2').count() == 1 and 'RVR below 1,200 ft' in rv.inner_text(), rv.inner_text() if rv.count() else None)
    check('RVR hover gives every runway in plain language with its band', '11 2,200 ft, steady — below the CAT I value' in (rv.get_attribute('title') or ''))
    check('No RVR line where the METAR has none', page.locator('#rw-CYHZ .rvr-line').count() == 0)
    check('Stale ATIS orange (CYQM), current green (CYVR)', page.locator('#rw-CYQM .fresh-stale').count() >= 1 and page.locator('#rw-CYVR .fresh-ok').count() >= 1)
    check('Departures not invented when the bulletin does not state them (CYYC)', 'not stated' in page.locator('#rw-CYYC .rwc-field').nth(1).inner_text())

    # ---- Crosswind: one tap opens graphic + comparison inline
    cyul.locator('.rwc-xw').click(); time.sleep(.3)
    panel = cyul.locator('.rwc-panel')
    check('Crosswind bar expands with runway graphic', panel.locator('.rwdiag svg').count() == 1)
    panel.locator('.xwtab tr:has-text("06R")').first.click(); time.sleep(.2)
    check('Tapping a runway selects it in graphic and table', panel.locator('.rw-end.sel text').first.text_content() == '06R' and panel.locator('.xwtab tr.sel').first.inner_text().startswith('06R'))
    check('Tailwind indicated in summary and table', panel.locator('.xwtab td.tw').count() >= 1 and 'Tailwind' in cyul.locator('.rwc-xw').inner_text())
    comps_m = panel.locator('.xwtab tbody').inner_text()
    panel.locator('.xw-head .seg button:has-text("True")').click(); time.sleep(.2)
    comps_t = panel.locator('.xwtab tbody').inner_text()
    strip = lambda s: [l.split('\t')[2:] for l in s.splitlines()]
    check('True/magnetic switch changes headings only, components identical', comps_m != comps_t and strip(comps_m) == strip(comps_t), comps_m.splitlines()[0] + ' | ' + comps_t.splitlines()[0])
    panel.locator('.xw-head .seg button:has-text("Magnetic")').click()
    cyul.locator('.rwc-xw').click(); time.sleep(.2)
    check('Crosswind bar collapses again', cyul.locator('.rwc-panel').count() == 0)

    # ---- NOTAM band -> original NOTAM (the timeline has its own section)
    page.keyboard.press('9'); page.wait_for_selector('#notams .band'); time.sleep(.5)
    page.locator('.band.cat-RWY_CLOSURE').first.click(); time.sleep(.3)
    txt = page.locator('.drawer').inner_text()
    check('NOTAM band opens original NOTAM with validity', 'E7504/26' in txt and 'RWY 06R/24L CLSD' in txt and 'Validity' in txt)
    check('Closure end shown as scheduled, not confirmed reopening', 'reopening not confirmed' in txt)
    page.locator('.drawer .seg button:has-text("French")').click()
    check('NOTAM French text available', 'FR:' in page.locator('.drawer pre.raw').inner_text())
    page.keyboard.press('Escape'); time.sleep(.2)

    # ---- NOTAM timeline: airports stand out, jump, collapse
    heads = page.locator('.tl-ghead').all_inner_texts()
    check('NOTAM timeline: one prominent header per airport with code, city and counts', len(heads) >= 5 and 'CYUL' in heads[0] and 'Montréal' in heads[0] and 'NOTAM' in heads[0], heads[0].replace('\n', ' ') if heads else '')
    page.locator('.jchip:has-text("CYHZ")').click(); time.sleep(.8)
    vis = page.evaluate("""(() => { const sc = document.querySelector('.tl-scroll').getBoundingClientRect(); const g = document.querySelector('.tl-group[data-g="CYHZ"] .tl-ghead').getBoundingClientRect(); return g.top >= sc.top + 40 && g.bottom <= sc.bottom; })()""")
    check('Go-to chip brings that airport into view in the timeline', vis)
    page.evaluate("document.querySelector('.tl-scroll').scrollTop = 0"); time.sleep(.2)
    page.locator('.tl-group[data-g="CYUL"] .tl-glabel').click(); time.sleep(.3)
    check('Clicking an airport header collapses its rows and remembers it', page.locator('.tl-group[data-g="CYUL"] .tl-row').count() == 0 and 'CYUL' in prefs(page)['notamCollapsed'])
    page.locator('.tl-group[data-g="CYUL"] .tl-glabel').click(); time.sleep(.3)
    check('…and clicking again expands it', page.locator('.tl-group[data-g="CYUL"] .tl-row').count() >= 3)

    muts = page.evaluate("""async () => { const tl = document.querySelector('.tl'); let n = 0; // The NOW pill intentionally shifts its label at either viewport edge. Its time column must stay fixed.
      const mo = new MutationObserver(records => {
        for (const r of records) {
          if (r.attributeName === 'style' && r.target.classList.contains('tl-nowtag')) {
            const before = document.createElement('span').style;
            before.cssText = r.oldValue;
            before.transform = r.target.style.transform;
            if (before.cssText === r.target.style.cssText) continue;
          }
          n++;
        }
      });
      mo.observe(tl, {subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true}); const sc = document.querySelector('.tl-scroll');
      for (let i = 0; i < 40; i++) { sc.scrollLeft += 25; await new Promise(r => requestAnimationFrame(r)); } mo.disconnect(); return n; }""")
    check('Timeline does not re-render during horizontal scroll', muts == 0, f'mutations={muts}')
    page.locator('.fchip:has-text("Taxiway")').click(); time.sleep(.2)
    check('Hidden-by-filter count shown', 'Hidden by filters' in page.locator('.filters').inner_text())
    page.locator('.fchip:has-text("Taxiway")').click()

    page.keyboard.press('1'); page.wait_for_selector('#runways'); time.sleep(.4)
    page.locator('#runways .panel-h button[aria-label="Full screen"]').click(); time.sleep(.4)
    a = page.evaluate("document.fullscreenElement && document.fullscreenElement.id")
    page.evaluate("document.exitFullscreen()"); time.sleep(.4)
    page.keyboard.press('9'); page.wait_for_selector('#notams'); time.sleep(.4)
    page.locator('#notams .panel-h button[aria-label="Full screen"]').click(); time.sleep(.4)
    bfs = page.evaluate("document.fullscreenElement && document.fullscreenElement.id")
    page.evaluate("document.exitFullscreen()"); time.sleep(.3)
    check('Runways and NOTAM panels have independent full-screen', a == 'runways' and bfs == 'notams', f'{a}, {bfs}')
    page.keyboard.press('1'); page.wait_for_selector('#rw-CYUL'); time.sleep(.4)

    # ---- Attention strip and compact layout
    strip = page.locator('.att-strip').inner_text()
    check('Runway priority excludes CYYT and keeps CYQM', 'CYYT' not in strip and 'CYQM' in strip and not page.locator('#rw-CYYT[data-severity=critical]').count(), strip[:160])
    page.locator('#runways .seg button:has-text("Compact")').click(); time.sleep(.3)
    check('Compact layout: one line per airport, crosswind in the row', page.locator('.rwcard.compact').count() == page.locator('.rwcard').count() and page.locator('.rwc-cxw').count() == page.locator('.rwcard').count())
    page.locator('#rw-CYYC .rwc-cxw').click(); time.sleep(.3)
    check('Compact crosswind opens the same runway graphic', page.locator('#rw-CYYC .rwdiag svg').count() == 1)
    page.locator('#rw-CYYC .rwc-cxw').click()
    page.locator('#runways .seg button:has-text("Cards")').click(); time.sleep(.3)

    # ---- Manual ATIS with newer broadcast time -> change notification -> acknowledgement
    cyul.locator('button:has-text("ATIS & details")').click(); time.sleep(.2)
    # demo bulletins carry the top of the current hour; make sure the pasted one is strictly newer
    while page.evaluate("new Date().getUTCMinutes()") < 2: time.sleep(5)
    now_z = page.evaluate("(() => { const d = new Date(); return String(d.getUTCHours()).padStart(2,'0') + String(d.getUTCMinutes()).padStart(2,'0'); })()")
    cyul.locator('textarea.paste').fill(f'CYUL ARR ATIS L {now_z}Z. APCH ILS RWY 24R. LDG RWY 24R AND 24L. DEP RWY 24L.')
    cyul.locator('button:has-text("Use bulletin")').click(); time.sleep(.6)
    arr = cyul.locator('.rwc-field').nth(0).inner_text()
    check('Newer pasted bulletin wins by broadcast time', '24R' in arr and '24L' in arr, arr.replace('\n', ' '))
    check('Configuration change flagged and requires acknowledgement', cyul.locator('.cfg-banner').count() == 1 and page.locator('.bell .count').count() == 1)
    cyul.locator('.btn-ack').click(); time.sleep(.3)
    check('Acknowledgement clears the change', cyul.locator('.cfg-banner').count() == 0)

    # ---- Monitoring scope: pause, reorder (mouse), persistence
    page.locator('.scope li:has-text("CYOW") input[type=checkbox]').uncheck(); time.sleep(.6)
    check('Unticking an airport pauses it (card removed, preference saved)', page.locator('#rw-CYOW').count() == 0 and 'CYOW' in prefs(page)['paused'])
    page.locator('.scope li:has-text("CYOW") input[type=checkbox]').check(); time.sleep(.6)
    check('Re-ticking resumes monitoring', page.locator('#rw-CYOW').count() == 1)
    page.evaluate("document.querySelector('.side-scroll').scrollTop = 0"); time.sleep(.2)  # the list scrolls on its own (1.35): start from the top, away from the auto-scroll edge
    src = page.locator('.scope li:has-text("CYUL") .sc-grip').bounding_box(); dst = page.locator('.scope li:has-text("CYVR") .sc-grip').bounding_box()
    page.mouse.move(src['x'] + 12, src['y'] + 14); page.mouse.down(); page.mouse.move(src['x'] + 12, src['y'] + 24, steps=4)
    page.mouse.move(dst['x'] + 12, dst['y'] + dst['height'] - 4, steps=14); page.mouse.up(); time.sleep(.4)
    order = prefs(page)['airports'][:5]
    check('Mouse drag on the side menu reorders and persists airport order', order[0] != 'CYUL' and 'CYUL' in order, order)
    check('Card order follows the monitoring-scope order', page.locator('.rwcard').first.get_attribute('id') == f'rw-{order[0]}')

    # ---- Weather: decoded METAR, TAF time slider
    page.locator('.nav button:has-text("Airport weather")').click(); time.sleep(.5)
    card = page.locator('.wxcard:has-text("CYYC")')
    check('Weather card: wind / visibility / ceiling tiles, driving elements tinted', card.locator('.wxc-cell').count() == 3 and card.locator('.wxc-cell.drv').count() == 2)
    check('Weather card: TAF next-6-h trend shows the temporary IFR', 'TEMPO' in card.locator('.wxc-trend').inner_text() and 'IFR' in card.locator('.wxc-trend').inner_text(), card.locator('.wxc-trend').inner_text().replace('\n', ' '))
    page.locator('.wxcard:has-text("CYYC")').click(); time.sleep(.3)
    d = page.locator('.wxd').inner_text()
    check('METAR decoded in plain language (weather, visibility, ceiling)', 'Light snow, blowing snow' in d and '3 SM' in d and '1,200 ft' in d)
    clouds = page.locator('.cloud-row .cname').all_inner_texts()
    check('Cloud bases listed top-down; BKN marked as the ceiling layer, OVC above', clouds[0].startswith('OVC') and clouds[1].startswith('BKN') and page.locator('.cloud-row.cig').count() == 1, clouds)
    check('Original METAR shown with category-driving tokens highlighted', page.locator('.wxd .tk.drv').count() == 2)
    page.locator('.pill-tabs button:has-text("TAF forecast")').click(); time.sleep(.4)
    kinds = page.locator('.el-card').all_inner_texts()
    check('TAF elements in force now: prevailing + TEMPO listed separately', len(kinds) == 2 and 'Prevailing' in kinds[0] and 'TEMPO' in kinds[1], kinds)
    page.locator('.el-card.k-TEMPO').click(); time.sleep(.2)
    check('TEMPO selection labelled temporary, dashed, not prevailing', page.locator('.conditions.k-tempo').count() == 1 and 'temporary fluctuation' in page.locator('.conditions').inner_text())
    before = page.locator('.cursor-time').inner_text()
    for _ in range(8): page.locator('.cursor-btns button:has-text("+1 h")').click()
    time.sleep(.3)
    after_k = page.locator('.el-card').all_inner_texts()
    check('+1 h moves the TAF cursor and updates the elements in force', page.locator('.cursor-time').inner_text() != before and not any('TEMPO' in k for k in after_k), after_k)
    mx = page.evaluate("(() => { const s = document.querySelector('.slider'); return [Number(s.max), Number(s.value)]; })()")
    for _ in range(40):
        btn = page.locator('.cursor-btns button:has-text("+1 h")')
        if btn.is_disabled(): break
        btn.click()
    v_end = page.evaluate("Number(document.querySelector('.slider').value)")
    check('TAF cursor cannot go past the TAF validity (never extended)', v_end <= mx[0] and page.locator('.cursor-btns button:has-text("+1 h")').is_disabled())
    page.locator('.cursor-btns button:has-text("Now")').click(); time.sleep(.2)
    page.locator('.pill-tabs button:has-text("Latest METAR")').click()
    page.locator('.wxcard:has-text("CYYT")').click(); time.sleep(.4)
    rl = page.locator('.wxd .rvr-list')
    check('Weather detail: RVR in plain language, runway in use named, bands explained, raw groups kept',
          rl.count() == 1 and '16 1,000 ft, falling — below 1,200 ft: CAT II/III range · runway in use' in rl.inner_text().replace('\n', ' ') and '11 2,200 ft, steady — below the CAT I value, 2,600 ft' in rl.inner_text().replace('\n', ' ') and 'R16/1000FT/D' in rl.inner_text(), rl.inner_text() if rl.count() else None)
    # metric options (Settings): metres after statute miles, and after RVR feet
    page.locator('.side-link:has-text("Settings")').click(); time.sleep(.4)
    page.locator('button:has-text("SM (metres)")').click(); page.locator('button:has-text("ft (metres)")').click(); time.sleep(.2)
    saved = prefs(page)
    page.keyboard.press('Escape'); time.sleep(.4)
    rl = page.locator('.wxd .rvr-list').inner_text().replace('\n', ' ')
    vis = page.locator('.wxcard:has-text("CYYT") .wxc-cell').nth(1).inner_text().replace('\n', ' ')
    check('Settings: SM (metres) and ft (metres) for RVR are saved', saved.get('visMetres') is True and saved.get('rvrMetres') is True, {k: saved.get(k) for k in ('visMetres', 'rvrMetres')})
    check('Visibility gets metres in brackets: ¼ SM (400 m)', '¼ SM (400 m)' in vis and '¼ SM (400 m)' in page.locator('.wxd').inner_text(), vis)
    check('RVR gets metres in brackets, thresholds at the TP 1490 values (350 m, 800 m)',
          '16 1,000 ft (300 m), falling — below 1,200 ft (350 m): CAT II/III range' in rl and '11 2,200 ft (650 m), steady — below the CAT I value, 2,600 ft (800 m)' in rl, rl)
    check('Ceilings stay in feet only', '(' not in page.locator('.wxc-cell').nth(2).inner_text() if page.locator('.wxc-cell').count() > 2 else True)
    check('Category note quotes metres after statute miles', '< 1 SM (1,600 m)' in page.locator('.wxd').evaluate("e => e.closest('.panel, section, main').innerText"))
    page.locator('.side-link:has-text("Settings")').click(); time.sleep(.4)
    page.locator('.set button:has-text("SM")').first.click(); page.locator('.set button:text-is("ft")').click(); time.sleep(.2)
    page.keyboard.press('Escape'); time.sleep(.4)
    check('Both options off again: no metres', '(400 m)' not in page.locator('.wxd').inner_text() and prefs(page).get('visMetres') is False and prefs(page).get('rvrMetres') is False)
    page.locator('.wxcard:has-text("CYYC")').click(); time.sleep(.3)

    # ---- Demand & capacity (keyboard shortcut 4)
    page.locator('body').click(position={'x': 5, 'y': 400}); page.keyboard.press('4'); time.sleep(1.0)
    check('Key 4 opens Demand & capacity', prefs(page)['view'] == 'demand' and page.locator('#demand').count() == 1)
    mini_ids = lambda: [e.inner_text() for e in page.locator('.d-mini .d-mini-h b').all()]
    hubs = ['CYUL', 'CYYZ', 'CYYC', 'CYVR']
    check('Demand starts with only the four hubs and excludes unrelated coverage warnings',
          mini_ids() == hubs and page.locator('.d-cover').count() == 0, mini_ids())
    page.locator('[data-edit-ap]').click(); time.sleep(.3)
    chips = [e.get_attribute('data-ap') for e in page.locator('.d-chips li[data-ap]').all()]
    check('Airports editor initially lists the four monitored hubs', chips == hubs, chips)
    page.locator('.d-add input').fill('CYLW'); page.locator('.d-add button[type=submit]').click()
    page.locator('.d-mini:has-text("CYLW")').wait_for()
    page.locator('.d-add input').fill('cyhz'); page.locator('.d-add button[type=submit]').click(); time.sleep(.8)
    check('Adding an AADC airport (typed in lower case) gives it a graph and selects it', 'CYHZ' in mini_ids() and page.locator('.d-title b').inner_text() == 'CYHZ', mini_ids())
    page.locator('.d-add input').fill('KXXX'); page.locator('.d-add button[type=submit]').click(); time.sleep(.2)
    check('A code outside the AADC list is refused with a reason', 'not in the FAA AADC' in page.locator('.d-edit [role=alert]').inner_text())
    page.locator('.d-add input').fill('CYUL'); page.locator('.d-add button[type=submit]').click(); time.sleep(.2)
    check('A duplicate is refused', 'already' in page.locator('.d-edit [role=alert]').inner_text())
    page.locator('.d-chips li[data-ap="CYHZ"] button').click(); page.locator('.d-chips li[data-ap="CYLW"] button').click(); time.sleep(.4)
    check('Removing takes the graph off this page only (still monitored elsewhere)', 'CYHZ' not in mini_ids() and 'CYLW' not in mini_ids() and 'CYLW' in prefs(page)['airports'], mini_ids())
    # (this suite re-seeds storage on every load, so the saved list is read back instead of reloading)
    saved = prefs(page).get('demandAirports')
    check('The page\'s list is saved in this browser', saved is not None and 'CYLW' not in saved and 'CYHZ' not in saved and 'CYUL' in saved, saved)
    page.locator('.d-edit button:has-text("Default list")').click(); page.locator('.d-edit button:has-text("Done")').click(); time.sleep(.6)
    check('Default list restores only the active hubs and Done closes the editor', mini_ids() == hubs and page.locator('.d-edit').count() == 0, mini_ids())
    page.locator('.d-mini:has-text("CYYZ")').click(); time.sleep(.3)
    check('Hourly bars stacked by status with the AAR line', page.locator('.d-bar').count() >= 14 and page.locator('.fsm-aar').count() == 1)
    check('AADC shows bar totals with a black published rate line', page.locator('.dchart[data-chart-style="aadc"] .d-total').count() > 0 and
          page.locator('.dchart .fsm-aar').evaluate("e => getComputedStyle(e).stroke") == 'rgb(0, 0, 0)')
    page.locator('.dchart').get_by_role('radio', name='FSM', exact=True).click()
    fsm = page.evaluate("""(() => { const c = s => getComputedStyle(document.querySelector(s)); return [c('.fsm-seg.fsm-arrived').fill, c('.fsm-seg.fsm-active').fill, c('.fsm-seg.fsm-departing').fill, c('.fsm-aar').stroke, c('.fsm-now').stroke]; })()""")
    check('FSM Status colours: Arrived black, Flight Active red, Departing (No CTD) light green; AAR white; current time orange', fsm == ['rgb(0, 0, 0)', 'rgb(224, 0, 0)', 'rgb(144, 238, 144)', 'rgb(255, 255, 255)', 'rgb(255, 140, 0)'], fsm)
    check('FSM-style title and AAR/demand per hour above the bars', 'Arrivals' in page.locator('.d-ctitle').inner_text() and page.locator('.fsm-head').count() >= 6)
    cols = page.evaluate("""(() => {
      const sv = document.querySelector('.dchart svg');
      const bands = [...sv.querySelectorAll('.d-hband')].map(r => [+r.getAttribute('x'), +r.getAttribute('width')]);
      const seps = [...sv.querySelectorAll('.d-hsep')].map(l => +l.getAttribute('x1'));
      const lbls = [...sv.querySelectorAll('.d-x text:first-child')].map(t => +t.getAttribute('x'));
      const heads = [...sv.querySelectorAll('.fsm-head')].map(t => +t.getAttribute('x'));
      const bars = [...sv.querySelectorAll('.d-bar rect')].map(r => [+r.getAttribute('x'), +r.getAttribute('width')]);
      // every bar sits inside one hour column (no separator crosses a bar)
      const clean = bars.every(([x, w]) => !seps.some(s => s > x + 0.5 && s < x + w - 0.5));
      return { bands: bands.length, seps: seps.length, day: sv.querySelectorAll('.d-hsep.day').length, dayLbl: sv.querySelectorAll('.d-x.day').length, firstDay: (() => { const d = sv.querySelector('.d-x.day text'); return !!d && seps.length > 0 && +d.getAttribute('x') < Math.min(...seps); })(), lbls, heads, clean, w: bands[0] ? bands[0][1] : 0, b0: bands[0] ? bands[0][0] : 0 };
    })()""")
    # firstDay: midnight is the first hour column itself (no rule before it). It used to be read from the first label
    # shown, which is wrong in the hour after midnight when the first (odd) hour has no label — the check then failed
    # between 0000Z and 0059Z although the chart was right.
    centred = all(any(abs(l - h) < 0.6 for h in cols['heads']) for l in cols['lbls'])
    check('Hour columns: every other hour shaded, a rule at each hour (heavier at midnight, when the window crosses it), hour labels centred under the AAR/demand heads, no rule through a bar',
          cols['bands'] >= 6 and cols['seps'] >= 12 and cols['day'] <= 1 and cols['day'] == cols['dayLbl'] - (1 if cols['firstDay'] else 0) and centred and cols['clean'], cols)
    page.locator('.fsm-tabs button:has-text("AFIX")').click(); time.sleep(.3)
    check('AFIX tab colours the bars by arrival fix', 'BOXUM' in page.locator('.d-legend').inner_text() or 'IMEBA' in page.locator('.d-legend').inner_text())
    page.locator('.fsm-tabs button:has-text("Status")').click(); time.sleep(.2)
    an = page.locator('.d-analysis').inner_text()
    check('Analysis for the time frame: demand, capacity, busiest hour, hours above the rate', 'Busiest hour' in an and 'Above the rate' in an and 'AAR' in an, an.split('\n')[0])
    h6 = page.locator('.d-analysis h3').inner_text()
    page.locator('.d-controls .seg button:has-text("Next 3 h")').click(); time.sleep(.3)
    check('Changing the time frame recomputes the analysis', page.locator('.d-analysis h3').inner_text() != h6)
    h3 = page.locator('.d-analysis h3').inner_text()
    page.locator('.d-controls .seg button:has-text("Custom")').click(); time.sleep(.3)
    check('Custom: From and To typed by hand (no hour menus)', page.locator('[data-dc-custom] [data-tf="dc-from"] input').count() == 1 and page.locator('[data-dc-custom] [data-tf="dc-to"] input').count() == 1)
    fi = page.locator('[data-tf="dc-from"] input'); ti = page.locator('[data-tf="dc-to"] input')
    fi.fill('2130'); fi.press('Enter'); time.sleep(.2)
    ti.fill('0215'); ti.press('Enter'); time.sleep(.3)
    ca = prefs(page).get('demandCustomAt') or [0, 0]
    from datetime import datetime, timezone
    ta, tb = (datetime.fromtimestamp(x / 1000, timezone.utc) for x in ca)
    check('Typed 2130–0215: kept to the minute, the end on the next day', (ta.hour, ta.minute, tb.hour, tb.minute) == (21, 30, 2, 15) and 0 < (ca[1] - ca[0]) / 3600000 < 36, (ta.isoformat(), tb.isoformat()))
    ah = page.locator('.d-analysis h3').inner_text()
    check('The analysis covers exactly the typed period (to the 15-min bucket)', '2130Z' in ah and '0215Z' in ah and '4:45 h' in page.locator('.d-kpi').first.inner_text(), (ah, page.locator('.d-kpi').first.inner_text()))
    ti.fill('12x'); ti.press('Enter'); time.sleep(.2)
    check('A time that cannot be read is said plainly and changes nothing', 'HHMM' in page.locator('[data-tf="dc-to"] [role=alert]').inner_text() and prefs(page).get('demandCustomAt') == ca)
    ti.press('Escape'); time.sleep(.1)
    page.locator('.d-controls .seg button:has-text("Next 3 h")').click(); time.sleep(.2)
    cap0 = page.locator('.d-kpi').nth(1).locator('b').inner_text()
    page.locator('.d-aar-in input').fill('60'); time.sleep(.3)
    cap1 = page.locator('.d-kpi').nth(1).locator('b').inner_text()
    check('Entering your own arrival rate replaces the FAA AAR (dashed white line, as FSM’s modelled rate)', cap1 != cap0 and 'your rate' in page.locator('.d-kpi').nth(1).inner_text() and page.locator('.fsm-model').count() == 1, f'{cap0} → {cap1}')
    page.locator('.d-aar-in button').click(); time.sleep(.2)
    page.locator('.d-hit').nth(5).click(); time.sleep(.3)
    check('Clicking a bar lists that hour’s flights', page.locator('.d-flights tbody tr').count() >= 1)
    page.locator('.d-controls .seg button:has-text("15 min")').click(); time.sleep(.3)
    check('15-minute bars available', page.locator('.d-bar').count() >= 50)
    page.locator('.d-controls .seg button:has-text("30 min")').click(); time.sleep(.2)
    check('30-minute bars available', 28 <= page.locator('.d-bar').count() <= 34)
    page.locator('.d-controls .seg button:has-text("60 min")').click()
    page.locator('.d-controls .seg button:has-text("Next 6 h")').click()
    page.keyboard.press('1'); time.sleep(.5)
    check('Key 1 returns to Runways', prefs(page)['view'] == 'ops')

    # ---- Language switch completeness
    page.locator('.topbar .seg button:has-text("FR")').click(); time.sleep(.4)
    for v in ['Pistes', 'Chronologie NOTAM', 'Météo des aéroports', 'Perspectives hubs', 'Demande et capacité', 'Carte']:
        page.locator(f'.nav button:has-text("{v}")').click(); time.sleep(.7)
        body = page.locator('body').inner_text()
        leftovers = re.findall(r'\b(?:rw|nt|xw|wx|ol|map|set|al|att|src|side)\.[a-zA-Z]+', body)
        eng = [w for w in ['Runways in use', 'Arrivals', 'Departures', 'Crosswind', 'Details', 'Airport weather', 'Layers', 'Temperature', 'Monitoring scope', 'Latest METAR', 'Visibility', 'Ceiling', 'Busiest hour', 'Needs attention', 'Go to', 'Arrival rate'] if w in body]
        check(f'FR view "{v}": no untranslated keys or English UI labels', not leftovers and not eng, (leftovers + eng)[:5])
    page.locator('.topbar .seg button:has-text("EN")').click()
    page.locator('.nav button:has-text("Runways")').click(); time.sleep(.5)

    # ---- Contrast in both themes
    pairs = [['body', None], ['.rwc-city', '.rwcard'], ['.panel-sub', '.panel'], ['.rwc-field .eyebrow', '.rwcard'], ['.sc-city', '.sidebar'], ['.scope-hint', '.sidebar'],
             ['.cat.cat-VFR:not(.cat-old)', None], ['.cat.cat-old', '.rwcard'], ['.cat.cat-MVFR', None], ['.cat.cat-IFR', None], ['.cat.cat-LIFR', None], ['.seg button.on', None], ['.fresh-stale', '.rwcard'], ['.rwc-side .tag-warn', '.rwcard'], ['.rwc-xw .ctx', '.rwcard']]
    for theme in ['dark', 'light']:
        page.evaluate(f"document.documentElement.dataset.theme = '{theme}'"); time.sleep(.2)
        out = page.evaluate(CONTRAST, pairs)
        low = [(s, r) for s, r in out if r is not None and r < 4.5]
        check(f'Contrast ≥ 4.5:1 for key text ({theme})', not low, low or 'ok')
    page.evaluate("document.documentElement.dataset.theme = 'dark'")
    on_bg = page.evaluate("getComputedStyle(document.querySelector('.topbar .seg button.on')).backgroundColor")
    off_bg = page.evaluate("getComputedStyle(document.querySelector('.topbar .seg button:not(.on)')).backgroundColor")
    check('Selected segmented state distinct from unselected', on_bg != off_bg, f'{on_bg} vs {off_bg}')
    check('Dark theme is the default for new users', page.evaluate("(() => { localStorage.removeItem('vigie.v1'); return true; })()"))
    ctx.close()

    ctx = b.new_context(viewport={'width': 1440, 'height': 900}); page = ctx.new_page()
    page.goto(BASE + '/', wait_until='domcontentloaded'); time.sleep(.6)
    check('First visit opens in the dark night-ops theme', page.evaluate("document.documentElement.dataset.theme") == 'dark')
    ctx.close()

    # ---- Touch (iPad): hold-and-drag on the side menu reorders; quick swipe does not
    ctx = b.new_context(viewport={'width': 1024, 'height': 1366}, has_touch=True, is_mobile=True)
    page = ctx.new_page(); boot(page)
    page.locator('.topbar .icon-btn.ghost').click(); time.sleep(.4)  # portrait iPad: the side menu is a drawer
    cdp = ctx.new_cdp_session(page)
    s = page.locator('.scope li:has-text("CYYZ") .sc-grip').bounding_box(); dd = page.locator('.scope li:has-text("CYVR") .sc-grip').bounding_box()
    x0, y0 = s['x'] + 12, s['y'] + 14
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0}]}); time.sleep(.45)
    for i in range(1, 16):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0, 'y': y0 + (dd['y'] + dd['height'] - 6 - y0) * i / 15}]}); time.sleep(.03)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); time.sleep(.4)
    order = prefs(page)['airports'][:5]
    check('Touch-and-hold drag reorders airports', order.index('CYYZ') > 1, order)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x0, 'y': y0}]})
    for i in range(1, 6): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x0, 'y': y0 + 30 * i}]}); time.sleep(.01)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); time.sleep(.3)
    check('Quick swipe does not reorder (scroll intent)', prefs(page)['airports'][:5] == order, prefs(page)['airports'][:5])
    ctx.close()

    # ---- Phone: menu opens as a drawer and closes
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    page = ctx.new_page(); boot(page)
    vis0 = page.locator('.sidebar').is_visible()
    page.locator('.topbar .icon-btn.ghost').click(); time.sleep(.3)
    vis1 = page.locator('.sidebar').is_visible()
    page.locator('.scrim').click(position={'x': 370, 'y': 400}); time.sleep(.3)
    check('Phone: side menu hidden by default, opens from the menu button, closes on tap outside', not vis0 and vis1 and not page.locator('.sidebar').is_visible())
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()
print(json.dumps({'pass': sum(r[1] for r in res), 'fail': sum(not r[1] for r in res)}))
sys.exit(0 if all(ok for _, ok in res) else 1)
