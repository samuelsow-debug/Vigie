"""GDP model checks on demo AADC data. /api/tiers is mocked with TEST tiers (the ATFM Policy Manual tiers are
kept on the server, not in this repository). Usage: python3 e2e/gdp_model.py [base_url]"""
import json, re, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TIERS = {'configured': True, 'tiers': {'CYUL': [['Test tier 1', 'CZY CZU ZNY'], ['Test tier 2', 'ALL CONTINENTAL US AND CANADA']]}}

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
    check('Inputs: start, end, program rate, scope, pop-ups', all(form.get_by_text(x, exact=True).count() for x in ['Start', 'End', 'Program rate', 'Scope', 'Pop-ups']))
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
    page.locator('.disc summary', has_text='Pop-up levels').click(); time.sleep(.2)
    page.locator('.gdp .disc', has_text='Pop-up levels').locator('input[type=number]').nth(2).fill('30'); time.sleep(.4)
    a6 = num(kpi(page, 'Average delay'))
    check('The levels can be adjusted (High 30 %)', 'High (30 %)' in pu.inner_text() and a6 >= a5, (a5, a6))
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

    # CYYZ demo has a program in effect
    ctx, page = new_page({'configured': True, 'tiers': {'CYYZ': [['Test tier', 'ALL']]}})
    page.locator('.d-minis button, .d-minis [role=button], .d-minis > *', has_text='CYYZ').first.click(); time.sleep(.4)
    page.get_by_role('tab', name='GDP model').click(); time.sleep(.6)
    check('An existing GDP is flagged (delays would stack)', 'already in effect' in page.locator('.gdp-res').inner_text())
    ctx.close()

    # no tiers on the server, French
    ctx, page = new_page({'configured': False, 'tiers': {}}, lang='fr')
    page.get_by_role('tab', name='Modèle de GDP').click(); time.sleep(.6)
    t = page.locator('.gdp').inner_text()
    check('Without tiers: says so (in French) and asks for the facilities', 'Aucun tier configuré' in t and 'Choisissez un tier' in t)
    page.locator('.gdp-scope textarea').fill('CZY CZU ZNY'); time.sleep(.5)
    check('A typed scope works without tiers', page.locator('.gdp-res').count() == 1 and 'Personnalisée' in page.locator('.gdp-summary p').inner_text())
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
