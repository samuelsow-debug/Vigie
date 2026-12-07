"""AAR by period on the Demand page (1.39): several of your own arrival rates, each from a time until a time.
Demo data (invented demand). Usage: python3 e2e/aar_periods.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def num(s):
    s = s.strip().replace('+', '')
    try: return float(s)
    except ValueError: return None

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    ctx = b.new_context(viewport={'width': 1440, 'height': 1100})
    page = ctx.new_page()
    page.on('pageerror', lambda e: errs.append(str(e)))
    st = {'state': {'prefs': {'lang': 'en', 'view': 'demand', 'demo': True, 'demandSel': 'CYYZ', 'demandFrame': 'next6', 'demandGran': 60, 'demandMode': 'demand', 'timeMode': 'utc'}}, 'version': 2}
    page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)

    def table():
        dis = page.locator('details:has(summary:has-text("Hour-by-hour table"))')
        if dis.count() and dis.first.get_attribute('open') is None:
            dis.first.locator('summary').click(); time.sleep(.2)
        rows = page.locator('.d-htab tbody tr')
        out = []
        for i in range(rows.count()):
            c = rows.nth(i).locator('td')
            out.append(num(c.nth(c.count() - 2).inner_text()))
        return out
    def faa_heads():
        return [x.inner_text() for x in page.locator('.fsm-head').all()]

    kpi = lambda: page.locator('.d-kpi').nth(1)
    cap0 = kpi().locator('b').inner_text()
    base_rows = table()
    tog = page.locator('[data-aar-toggle]')
    check('Demand controls: "AAR by period" beside the single arrival rate', tog.count() == 1 and page.locator('[data-aar-single]').count() == 1, tog.inner_text() if tog.count() else '')
    tog.click(); time.sleep(.2)
    ed = page.locator('[data-aar-periods]')
    check('Editor opens with how the periods apply (outside them: the FAA AAR)', ed.count() == 1 and 'Outside them: the FAA AAR' in ed.inner_text(), ed.inner_text()[:160] if ed.count() else '')

    page.locator('[data-aar-add]').click(); time.sleep(.3)
    r0 = page.locator('[data-aar-row="0"]')
    f0 = page.locator('[data-tf="aarp-from-0"] input').input_value()
    u0 = page.locator('[data-tf="aarp-to-0"] input').input_value()
    hh = int(f0[:2])
    check('Add a period: from the current hour, until 2 h later, at the rate now in force', r0.count() == 1 and f0.endswith('00') and u0 == f'{(hh + 1) % 24:02d}59', f'{f0}–{u0} rate {page.locator("[data-aar-rate=\"0\"]").input_value()}')

    page.locator('[data-aar-rate="0"]').fill('10'); time.sleep(.4)
    rows = table()
    check('Rate 10 for those two hours: the hour-by-hour AAR reads 10, 10 then the FAA AAR', rows[:2] == [10, 10] and rows[2:] == base_rows[2:], f'{base_rows} → {rows}')
    check('Capacity and wording follow ("your rates by period, FAA AAR elsewhere"); dashed line drawn; button counts 1',
          kpi().locator('b').inner_text() != cap0 and 'your rates by period, FAA AAR elsewhere' in kpi().inner_text() and page.locator('.fsm-model').count() == 1 and '(1)' in tog.inner_text(), f'{cap0} → {kpi().locator("b").inner_text()}')

    # a second period starts where the first ends
    page.locator('[data-aar-add]').click(); time.sleep(.3)
    f1 = page.locator('[data-tf="aarp-from-1"] input').input_value()
    check('A second period starts where the first ends (until hh59 → from the next hour)', f1 == f'{(hh + 2) % 24:02d}00', f'{u0} → {f1}')
    page.locator('[data-aar-rate="1"]').fill('20'); time.sleep(.3)
    # single rate elsewhere
    page.locator('[data-aar-single]').fill('40'); time.sleep(.3)
    check('With a single rate too, the editor says it applies outside the periods', 'Outside them: your rate 40' in ed.inner_text())
    # end the first period at half past the hour: that hour is half 10, half 40
    page.locator('[data-tf="aarp-to-0"] input').fill(f'{(hh + 1) % 24:02d}30'); page.keyboard.press('Enter'); time.sleep(.4)
    rows = table()
    check('Periods to the minute: first period until hh+1:30 → hour 2 = 30 min at 10 + 30 min at 40 = 25; then 20, 20; then 40', rows[:6] == [10, 25, 20, 20, 40, 40], rows)
    check('KPI wording with a single rate: "your rates by period, 40/h elsewhere"', 'your rates by period, 40/h elsewhere' in kpi().inner_text())

    # tooltip of a bar shows "Your rate" for the hour
    page.locator('.d-hit').nth(0).hover(); time.sleep(.2)
    tip = page.locator('.d-tip').inner_text() if page.locator('.d-tip').count() else ''
    check('Hover on a bar: FAA AAR and your rate for that period', 'AAR' in tip and 'Your rate' in tip, ' '.join(tip.split())[:120])

    # kept after reload
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    tog = page.locator('[data-aar-toggle]')
    check('Kept in the browser after reload (button counts 2)', '(2)' in tog.inner_text(), tog.inner_text())
    rows = table()
    check('Same capacities after reload', rows[:6] == [10, 25, 20, 20, 40, 40], rows)

    # GDP model uses them after the program
    page.locator('.d-mode button:has-text("GDP model")').click(); time.sleep(.6)
    after = page.locator('span[data-gdp-after]')
    check('GDP model: says it uses your AAR by period after the program', after.count() == 1 and 'your AAR by period' in after.inner_text(), after.inner_text() if after.count() else '')
    page.locator('.d-mode button:has-text("Demand")').first.click(); time.sleep(.4)

    # remove and clear
    tog.click(); time.sleep(.2)
    page.locator('[data-aar-remove="1"]').click(); time.sleep(.3)
    check('Remove one period', page.locator('[data-aar-row]').count() == 1 and '(1)' in tog.inner_text())
    page.locator('[data-aar-periods] button:has-text("Clear all periods")').click(); time.sleep(.2)
    page.locator('.d-aar-in button:has-text("Use FAA AAR")').click(); time.sleep(.3)
    rows = table()
    check('Clear all + Use FAA AAR: back to the FAA rates, no dashed line', rows == base_rows and page.locator('.fsm-model').count() == 0 and 'FAA AAR' in kpi().inner_text(), rows)

    # French
    page.evaluate("() => { const s = JSON.parse(localStorage.getItem('vigie.v1')); s.state.prefs.lang = 'fr'; localStorage.setItem('vigie.v1', JSON.stringify(s)); }")
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    page.locator('[data-aar-toggle]').click(); time.sleep(.2)
    t = page.locator('[data-aar-periods]').inner_text()
    check('French: AAR par période, Ajouter une période, l’AAR FAA', 'AAR par période' in t and 'Ajouter une période' in t and 'l’AAR FAA' in t, t[:120])
    check('No page errors', not errs, errs[:3])
    ctx.close(); b.close()

print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
