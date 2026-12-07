"""GDP model checks on demo AADC data. /api/tiers is mocked with TEST tiers (the ATFM Policy Manual tiers are
kept on the server, not in this repository). Usage: python3 e2e/gdp_model.py [base_url]"""
import json, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TIERS = {'configured': True, 'tiers': {'CYUL': [['Test tier 1', 'CZY CZU ZNY'], ['Test tier 2', 'ALL CANADA AND CONTINENTAL US']]}}

def kpi(page, label):
    return page.locator('.gdp-res .d-kpi', has=page.locator(f'text={label}')).locator('b').inner_text().strip()
def num(s):
    m = re.search(r'-?\d+', s); return int(m.group()) if m else None

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(tiers, lang='en'):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(tiers)))
        st = {'state': {'prefs': {'lang': lang, 'view': 'demand', 'demo': True, 'demandSel': 'CYUL', 'timeMode': 'utc'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
        return ctx, page

    ctx, page = new_page(TIERS)
    tab = page.get_by_role('tab', name='GDP model')
    check('A "GDP model" tab sits next to "Demand & analysis"', tab.count() == 1 and page.get_by_role('tab', name='Demand & analysis').count() == 1)
    tab.click(); time.sleep(.6)
    form = page.locator('.gdp-form')
    check('Inputs: start, end, program rate, scope, reserved pop-ups, model as of', all(form.get_by_text(x, exact=True).count() for x in ['Start', 'End (until)', 'Program rate', 'Scope', 'Reserved pop-ups', 'Model as of']))
    check('The first tier is preselected and fills the facilities field', page.locator('.gdp-form select').nth(2).input_value() == 'Test tier 1' and page.locator('.gdp-scope textarea').input_value() == 'CZY CZU ZNY')
    check('Tier source stated (server, not code)', 'held on the server' in page.locator('.gdp-scope').inner_text())
    c1 = num(kpi(page, 'Controlled flights')); a1 = num(kpi(page, 'Average delay'))
    check('Results: controlled flights and average delay with an impact level', c1 and c1 > 0 and a1 is not None and page.locator('.gdp-res .imp').count() == 1, (c1, a1, page.locator('.gdp-res .imp').inner_text() if page.locator('.gdp-res .imp').count() else ''))
    check('Chart shows controlled flights in the FSM EDCT colour', page.locator('.dchart .fsm-seg.fsm-edct').count() > 0 and 'Controlled (modelled EDCT)' in page.locator('.d-legend').inner_text())
    check('Program rate drawn as the dashed line, window highlighted', page.locator('.dchart path.fsm-model').count() == 1 and page.locator('.dchart rect.fsm-frame').count() == 1)
    rate_in = page.locator('.gdp-form input[type=number]').first
    r0 = int(rate_in.input_value())
    rate_in.fill(str(max(4, r0 - 8))); time.sleep(.5)
    a2 = num(kpi(page, 'Average delay'))
    check('A lower program rate gives more delay', a2 > a1, (r0, a1, a2))
    page.locator('.gdp-form select').nth(2).select_option('Test tier 2'); time.sleep(.5)
    c3 = num(kpi(page, 'Controlled flights'))
    check('A wider tier controls more flights', c3 >= c1 and page.locator('.gdp-scope textarea').input_value().startswith('ALL'), (c1, c3))
    page.locator('.gdp-scope textarea').fill('CZY CZU'); time.sleep(.4)
    check('Editing the facilities flags "edited for this program"', 'edited for this program' in page.locator('.gdp-scope').inner_text() and page.get_by_role('button', name='Reset to tier').count() == 1)
    page.get_by_role('button', name='Reset to tier').click(); time.sleep(.3)
    check('"Reset to tier" restores the published list', page.locator('.gdp-scope textarea').input_value().startswith('ALL') and 'edited for this program' not in page.locator('.gdp-scope').inner_text())
    a4 = num(kpi(page, 'Average delay'))
    pu = page.locator('.gdp-form select').nth(3)
    check('Pop-ups offered as None / Low / Medium / High / Custom', [o.inner_text() for o in pu.locator('option').all()] == ['None', 'Low (5 %)', 'Medium (10 %)', 'High (20 %)', 'Custom (per hour)'])
    pu.select_option('medium'); time.sleep(.4)
    am = num(kpi(page, 'Average delay'))
    pu.select_option('high'); time.sleep(.4)
    a5 = num(kpi(page, 'Average delay'))
    check('Medium then High hold back more slots and add delay', a4 <= am <= a5 and a5 > a4 and 'No pop-up allowance' not in page.locator('.gdp-res').inner_text() and re.search(r'\d+ slots/h held back at rate', page.locator('.gdp-form').inner_text()), (a4, am, a5))
    check('Summary names the pop-up level', 'Pop-ups: High (20 % of the rate' in page.locator('.gdp-summary p').inner_text())
    page.locator('.disc summary', has_text='Pop-ups and UDP settings').click(); time.sleep(.2)
    page.locator('.gdp .disc', has_text='Pop-ups and UDP settings').locator('input[type=number]').nth(4).fill('30'); time.sleep(.4)
    a6 = num(kpi(page, 'Average delay'))
    check('The levels can be adjusted (High 30 %)', 'High (30 %)' in pu.inner_text() and a6 >= a5, (a5, a6))
    check('…for this airport only: it now has its own levels', 'Levels for CYUL (its own)' in page.locator('[data-pu-for]').inner_text() and page.locator('[data-pu-reset]').count() == 1)
    page.locator('[data-pu-reset]').click(); time.sleep(.4)
    check('"Back to the general levels" returns to 5 / 10 / 20 %', 'High (20 %)' in pu.inner_text() and 'general' in page.locator('[data-pu-for]').inner_text())
    aft = page.locator('[data-gdp-after]')
    mx = lambda: num(kpi(page, 'Maximum delay'))
    m_aar = mx()
    check('After the program: the airport AAR by default; "Program rate continues" offered with its rate', aft.input_value() == 'aar' and re.search(r'Program rate continues \(\d+/h\)', aft.inner_text()) is not None, aft.inner_text())
    aft.select_option('program'); time.sleep(.5)
    m_prog = mx()
    check('"Program rate continues": the model reruns with the program\'s flights alone on the slots after the end (a different, bounded result)', m_prog is not None and m_prog != m_aar and m_prog < 600, (m_aar, m_prog))
    check('The choice is explained (not published by the FAA: compare both)', 'Which one FSM applies is not published' in page.locator('.gdp').inner_text())
    aft.select_option('aar'); time.sleep(.3)
    pu.select_option('custom'); time.sleep(.3)
    check('Custom keeps a per-hour count', page.locator('.gdp-form label', has_text='Pop-ups / h').count() == 1)
    summ = page.locator('.gdp-summary p').inner_text()
    check('Summary line for the GDP email, labelled as a model', summ.startswith('CYUL GDP model — Test tier 2') and 'program rate' in summ and 'not FSM' in summ, summ)
    page.locator('.disc summary', has_text='Controlled flights').click(); time.sleep(.3)
    rows = page.locator('.gdp-ftab tbody tr')
    delays = [int(rows.nth(i).locator('td').last.inner_text()) for i in range(min(rows.count(), 10))]
    check('Controlled flight list sorted by delay, with EDCT', rows.count() > 0 and delays == sorted(delays, reverse=True) and re.match(r'\d{4}Z', rows.first.locator('td').nth(4).inner_text().strip()), delays[:5])
    page.locator('.disc summary', has_text='Hour by hour').click(); time.sleep(.2)
    check('Hour-by-hour table with demand, rate and planned arrivals', page.locator('.gdp .d-htab tbody tr').count() >= 2)
    page.screenshot(path='docs/screenshots/demand-gdp-model.png', full_page=False)
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('The modelled program is kept after a reload', page.get_by_role('tab', name='GDP model').get_attribute('aria-selected') == 'true' and page.locator('.gdp-form input[type=number]').first.input_value() == str(max(4, r0 - 8)))
    page.get_by_role('button', name='Start over').click(); time.sleep(.4)
    check('"Start over" returns to the suggested program', page.locator('.gdp-form input[type=number]').first.input_value() == str(r0))
    ctx.close()

    # typed times to the minute and AAR by hour
    ctx, page = new_page(TIERS)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.6)
    st_in, en_in = page.locator('[data-tf=start] input'), page.locator('[data-tf=end] input')
    h0 = int(st_in.input_value()[:2])
    s_txt, e_txt = f'{h0:02d}15', f'{(h0 + 3) % 24:02d}59'
    st_in.fill(s_txt); st_in.press('Enter'); time.sleep(.3)
    en_in.fill(e_txt); en_in.press('Enter'); time.sleep(.4)
    check('Start and end typed to the minute (an end at hh59 is read as until the next hour, and shown as typed)', st_in.input_value() == s_txt and en_in.input_value() == e_txt and page.locator('[data-ge-aar] label > span').last.inner_text() == f'{(h0 + 3) % 24:02d}00Z', (st_in.input_value(), en_in.input_value()))
    labels = [x.inner_text() for x in page.locator('[data-ge-aar] label > span').all()]
    check('AAR by hour shown with the program: one field per clock hour, the first from the start', len(labels) == 4 and labels[0] == f'{s_txt}Z' and labels[1] == f'{(h0 + 1) % 24:02d}00Z', labels)
    summ = page.locator('.gdp-summary p').inner_text()
    check('The program window follows the typed times', f'{s_txt}Z–{(h0 + 3) % 24:02d}59Z' in summ, summ[:160])
    avg = lambda: int(re.search(r'average delay (\d+) min', page.locator('.gdp-summary p').inner_text()).group(1))
    a0 = avg()
    aar = page.locator('[data-ge-aar] input')
    base = aar.first.input_value()
    aar.nth(1).fill('6'); time.sleep(.5)
    summ = page.locator('.gdp-summary p').inner_text()
    check('A changed hour is marked, used by the model and written in the summary', page.locator('[data-ge-aar] label.changed').count() == 1 and f'6 ({(h0 + 1) % 24:02d}00Z–{(h0 + 1) % 24:02d}59Z)' in summ, summ[:220])
    check('…and the model uses it: a lower AAR for that hour adds delay', avg() > a0, (a0, avg()))
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Typed times and hourly AAR kept after a reload', page.locator('[data-tf=start] input').input_value() == s_txt and page.locator('[data-ge-aar] label.changed').count() == 1)
    page.get_by_role('button', name=re.compile(r'All hours back to')).click(); time.sleep(.3)
    check('"All hours back" resets the hourly AAR', page.locator('[data-ge-aar] label.changed').count() == 0 and all(x.input_value() == base for x in page.locator('[data-ge-aar] input').all()))
    ctx.close()

    # CYYZ demo has a program in effect
    ctx, page = new_page({'configured': True, 'tiers': {'CYYZ': [['Test tier', 'ALL']]}})
    page.locator('.d-minis button, .d-minis [role=button], .d-minis > *', has_text='CYYZ').first.click(); time.sleep(.4)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.6)
    check('An existing GDP is flagged (delays would stack)', 'already in effect' in page.locator('.gdp-res').inner_text())
    rt = page.locator('.gdp-res').inner_text()
    check('…and how many controlled flights are modelled from a time that already includes its delay is said plainly (understated, not comparable with FSM)',
          re.search(r'\d+ of the \d+ controlled flights are modelled from a time that already includes', rt) is not None and 'understated' in rt, rt[:300])
    ctx.close()

    # no tiers on the server, French
    ctx, page = new_page({'configured': False, 'tiers': {}}, lang='fr')
    page.get_by_role('tab', name='Modèle de GDP').click(); time.sleep(.6)
    t = page.locator('.gdp').inner_text()
    check('Without tiers: says so (in French) and asks for the facilities', 'Aucun tier configuré' in t and 'Choisissez un tier' in t)
    page.locator('.gdp-scope textarea').fill('CZY CZU ZNY'); time.sleep(.5)
    check('A typed scope works without tiers', page.locator('.gdp-res').count() == 1 and 'Personnalisée' in page.locator('.gdp-summary p').inner_text())
    ctx.close()

    # a tier with sub-tiers on the model page too (invented tiers, array form as stored on the server)
    FAM = {'configured': True, 'tiers': {'CYUL': [['Test tier 1', 'CZY CZU'], ['Test tier 2', 'CZY CZU ZNY'], ['Test tier 2.1', 'CZY CZU ZNY ZOB'], ['Test tier 2.2', 'CZY CZU ZNY ZOB ZBW']]}}
    ctx, page = new_page(FAM)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.6)
    tsel = page.locator('.gdp-form select').nth(2)
    tsel.select_option('Test tier 2.1'); time.sleep(.4)
    bu = page.locator('[data-tier-bu]')
    st_ = [' '.join(x.split()) for x in bu.locator('.tier-bu-step').all_inner_texts()]
    check('Model: a tier with sub-tiers shows the base and what each sub-tier adds', st_ == ['Test tier 2 CZY CZU ZNY', '2.1 + ZOB', '2.2 + ZBW'] and ' '.join(bu.locator('[data-tier-sum]').inner_text().split()) == 'Test tier 2.1 = Test tier 2 + ZOB', st_)
    bu.locator('.tier-bu-step[data-step="Test tier 2.2"]').click(); time.sleep(.4)
    check('Model: tapping a step selects that tier and its facilities', tsel.input_value() == 'Test tier 2.2' and page.locator('.gdp-scope textarea').input_value() == 'CZY CZU ZNY ZOB ZBW')
    tsel.select_option('Test tier 1'); time.sleep(.3)
    check('Model: none for a tier without sub-tiers', page.locator('[data-tier-bu]').count() == 0)
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
