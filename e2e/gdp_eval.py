"""GDP evaluation tab: Vigie-measured delays (demo ETA log), FSM table paste and photo reading (/api/ocr mocked),
manual scope changes, period choices, report/CSV. /api/tiers mocked with TEST tiers. Usage: python3 e2e/gdp_eval.py [base]"""
import base64, json, re, sys, time
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TIERS = {'configured': True, 'tiers': {'CYYZ': [{'name': 'Test tier 1', 'scope': 'CZY CZU ZNY'}, {'name': 'Test tier 2', 'scope': 'ALL'}]}}
# Fixed clock: the demo arrivals are drawn from the minute of the hour, so an unpinned run could find no controlled flight in scope.
now = datetime(2026, 12, 1, 18, 5, tzinfo=timezone.utc)
prev = now.replace(minute=0, second=0, microsecond=0) - timedelta(hours=1)
hh = lambda m: (prev + timedelta(minutes=m)).strftime('%H%M')
FSM = '\n'.join([
    'ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY\tCTL_TYPE',
    f'ACA101\tCYOW\tCZU\t{hh(5)}\t30\tGDP',
    f'ACA102\tCYYC\tCZE\t{hh(15)}\t45\tGDP',
    f'DAL200\tKJFK\tZNY\t{hh(25)}\t60\tGDP',
    f'JZA300\tCYQB\tCZU\t{hh(35)}\t\tGDP',
    f'WJA400\tCYOW\tCZU\t{hh(70)}\t90\tGDP',
])
# a clean invented FSM list for the program's first hour (1800Z–1859Z): Test tier 1 (CZY CZU ZNY) captures TST301 25,
# TST303 55, TST304 0, TST306 18 → 98 min ÷ 4 = 24.5 min (Moderate); TST302, TST305, TST307 are outside the scope
FSM_A = '\n'.join([
    'ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY',
    'TST301\tCYOW\tCZU\t1804\t25', 'TST302\tCYYC\tCZE\t1809\t40', 'TST303\tKJFK\tZNY\t1816\t55', 'TST304\tCYQB\tCZU\t1822\t0',
    'TST305\tKORD\tZAU\t1830\t35', 'TST306\tCYUL\tCZU\t1841\t18', 'TST307\tCYHZ\tCZM\t1850\t12',
])
OCR_TEXT = 'ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY\n' + f'POE500\tCYUL\tCZU\t{hh(40)}\t20'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    ocr_providers = []
    def new_page(lang='en', ocr=None, demo=True, demand=None, tiers=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1100}, accept_downloads=True)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time(now)
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(tiers or TIERS)))
        if ocr is not None:
            def read_photo(r):
                ocr_providers.append(r.request.headers.get('x-vigie-ai'))
                r.fulfill(status=ocr[0], content_type='application/json', body=json.dumps(ocr[1]))
            page.route('**/api/ocr', read_photo)
        if demand is not None:
            page.route('**/api/demand**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(demand)))
        st = {'state': {'prefs': {'lang': lang, 'view': 'demand', 'demo': demo, 'demandSel': 'CYYZ', 'timeMode': 'utc', 'demandMode': 'eval'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
        return ctx, page
    kpi = lambda page, k: page.locator(f'[data-ge-kpi="{k}"] b').inner_text().strip()
    captured = lambda page: int(kpi(page, 'cap'))
    LEVELS = ('Nil', 'Low', 'Moderate', 'High')
    def maths(page):
        m = re.search(r'(\d+) min of program delay ÷ (\d+) captured flights = ([\d.]+) min on average', page.locator('[data-ge-maths]').inner_text())
        return (int(m.group(1)), int(m.group(2)), float(m.group(3))) if m else None

    ctx, page = new_page(ocr=(200, {'configured': True, 'text': OCR_TEXT, 'complete': True, 'parts': 1}))
    check('"GDP evaluation" tab, with steps 1–4', page.get_by_role('tab', name='GDP evaluation').get_attribute('aria-selected') == 'true' and page.locator('.gde-step h3 .gde-n').count() == 4)
    check('Only the FSM list: no choice of source (the FAA arrival list is not offered), paste box shown, nothing evaluated until a list is given',
          page.get_by_role('radio', name='FAA arrival list (Vigie)').count() == 0 and page.locator('.gde-paste').count() == 1
          and 'The FAA arrival list is not used here' in page.locator('[data-ge-how]').inner_text() and page.locator('.gde-tab tbody tr').count() == 1
          and 'No FSM list yet' in page.locator('[data-ge-norows]').inner_text() and 'No FSM list yet' in page.locator('[data-ge-maths]').inner_text(), page.locator('[data-ge-how]').inner_text()[:160])
    check('Previous hour offered with its times; the period is taken by arrival time', page.get_by_role('radio', name=re.compile(r'Previous hour \(\d{4}Z–\d{4}Z\)')).count() == 1 and page.get_by_role('radio', name='Arrival time').get_attribute('aria-checked') == 'true')
    page.locator('.gde-paste').fill(FSM_A); time.sleep(.5)
    page.get_by_role('radio', name='Since GDP start').click(); time.sleep(.5)
    c0 = captured(page)
    rows = page.locator('.gde-tab tbody tr')
    mt = maths(page)
    check('Since GDP start (1800Z–1859Z): 7 arrivals, 4 captured, Moderate', c0 == 4 and int(kpi(page, 'arr')) == 7 and page.locator('.gde-banner b').inner_text().strip() == 'Moderate' and int(kpi(page, 'arr')) == rows.count() and page.locator('.gde-banner b').inner_text().strip() in LEVELS, (kpi(page, 'arr'), rows.count(), c0, page.locator('.gde-banner').inner_text()))
    check('The maths is written out: 98 min ÷ 4 captured flights = 24.5 min', mt == (98, 4, 24.5) and mt[1] == c0 and str(mt[0]) == kpi(page, 'total') and abs(mt[0] / mt[1] - mt[2]) < 0.06, (mt, page.locator('[data-ge-maths]').inner_text()))
    check('Every arrival of the period listed; the captured ones highlighted', page.locator('.gde-tab tbody tr.in').count() == c0 and rows.count() >= c0)
    dvals = lambda: [int(v) for v in page.locator('.gde-tab tbody tr.in input[data-dly]').evaluate_all('els => els.map(e => e.value)') if v != '']
    check('Each captured flight shows its program delay in minutes and where the figure comes from; they add up to the total',
          len(dvals()) == c0 and sum(dvals()) == mt[0] and page.locator('.gde-tab tbody tr.in [data-fig]').count() == c0
          and set(page.locator('.gde-tab tbody tr.in [data-fig]').evaluate_all('els => els.map(e => e.dataset.fig)')) == {'fsm'}, (sum(dvals()), mt))
    row = page.locator('.gde-tab tbody tr.in').first
    row.locator('input[type=checkbox]').uncheck(); time.sleep(.3)
    check('Unticking a flight leaves it out of the captured flights and marks it manual', captured(page) == c0 - 1 and page.locator('.gde-tab .tag', has_text='manual').count() == 1)
    page.locator('.gde-tab tbody tr.manual input[type=checkbox]').check(); time.sleep(.3)
    check('Ticking it back clears the manual mark', captured(page) == c0 and page.locator('.gde-tab .tag', has_text='manual').count() == 0)
    rc = page.locator('[data-ge-recap]')
    rct = rc.inner_text() if rc.count() else ''
    check('Recap under the list: arrivals in the period, captured (in scope), total delay, average with the division, maximum, impact — same figures as above',
          rc.count() == 1 and all(w in rct for w in ['ARRIVALS IN THE PERIOD', 'CAPTURED (IN SCOPE)', 'TOTAL PROGRAM DELAY', 'AVERAGE DELAY', 'MAXIMUM DELAY', 'IMPACT'])
          and re.search(r'ARRIVALS IN THE PERIOD\s+' + str(rows.count()) + r'\b', rct) is not None and re.search(r'CAPTURED \(IN SCOPE\)\s+' + str(c0) + r'\b', rct) is not None
          and page.locator('.gde-banner b').inner_text().strip() in rct and f'{mt[0]} min' in rct and f'{mt[0]} ÷ {mt[1]}' in rct, rct.replace('\n', ' | '))
    page.get_by_role('radiogroup', name='Order').get_by_role('radio', name='Largest delay first').click(); time.sleep(.3)
    dl = dvals()
    mxm = re.search(r'MAXIMUM DELAY\s+(\d+) min', page.locator('[data-ge-recap]').inner_text())
    check('"Largest delay first": captured flights lead, largest first (TST303 55), and the recap maximum is the first row',
          dl == [55, 25, 18, 0] and dl == sorted(dl, reverse=True) and 'in' in (page.locator('.gde-tab tbody tr').first.get_attribute('class') or '') and mxm is not None and int(mxm.group(1)) == dl[0], (dl[:5], mxm.group(0) if mxm else None))
    page.get_by_role('radiogroup', name='Order').get_by_role('radio', name='By time').click(); time.sleep(.2)
    # a delay typed by hand replaces the figure; clearing the box goes back
    first = page.locator('.gde-tab tbody tr.in').first
    acid = first.locator('td.mono b').inner_text()
    box = first.locator('input[data-dly]')
    old = int(box.input_value())
    box.fill(str(old + 40)); box.press('Enter'); time.sleep(.4)
    mt2 = maths(page)
    rep = page.locator('.gde-report').input_value()
    check('Typing a delay for a flight replaces its figure: marked "typed", total and average redone, noted in the report',
          mt2 is not None and mt2[0] == mt[0] + 40 and mt2[1] == mt[1] and page.locator('.gde-tab tbody tr.in').first.locator('[data-fig]').get_attribute('data-fig') == 'typed'
          and f'Delays typed by hand: {acid} {old + 40}' in rep, (mt, mt2, rep[-120:]))
    box = page.locator(f'.gde-tab input[data-dly="{acid}"]')
    box.fill(''); box.press('Enter'); time.sleep(.4)
    check('Clearing the box goes back to the original figure', maths(page) == mt and box.input_value() == str(old) and 'Delays typed by hand' not in page.locator('.gde-report').input_value(), (maths(page), box.input_value()))
    check('Hourly program log present', page.locator('.gde details').first.locator('tbody tr').count() >= 1)

    # FSM table
    page.locator('.gde-paste').fill(FSM); time.sleep(.4)
    sels = page.locator('.gde-map thead select')
    check('Columns recognised (DCENTR, CTA, program delay)', [sels.nth(i).input_value() for i in range(sels.count())] == ['acid', 'origin', 'center', 'cta', 'delay', 'ctl'])
    page.get_by_role('radio', name=re.compile(r'Previous hour')).click(); time.sleep(.4)
    page.locator('.gdp-form select').nth(2).select_option('Test tier 1'); time.sleep(.3)
    t = page.locator('.gde-res').inner_text()
    nf = page.locator('[data-ge-nofig]').inner_text() if page.locator('[data-ge-nofig]').count() else ''
    mm = page.locator('[data-ge-maths]').inner_text()
    check('FSM list, previous hour: 4 arrivals, 3 captured (CZU 30, ZNY 60, CZU without a figure; CZE outside the scope)', kpi(page, 'arr') == '4' and captured(page) == 3, t[:200])
    check('A captured flight without a figure counts as 0 and the result is shown as a minimum (≥), with what to do',
          kpi(page, 'total') == '≥ 90' and 'at least 90 min ÷ 3 captured flights = at least 30.0 min' in mm and page.locator('.gde-banner b').inner_text().startswith('≥ ')
          and '1 captured flights have no program delay figure' in nf and 'no figure' in page.locator('.gde-tab tbody tr', has_text='JZA300').inner_text(), (kpi(page, 'total'), mm, nf))
    page.get_by_label('Captured flights without a delay figure had no program delay (count them as a known 0)').check(); time.sleep(.3)
    check('"Had no program delay" makes it a known 0: 90 ÷ 3 = 30.0, no longer a minimum', maths(page) == (90, 3, 30.0) and kpi(page, 'total') == '90' and page.locator('[data-ge-nofig]').count() == 0, page.locator('[data-ge-maths]').inner_text())
    page.get_by_label('Captured flights without a delay figure had no program delay (count them as a known 0)').uncheck(); time.sleep(.2)
    check('Smallest tier shown per flight', 'Test tier 1' in page.locator('.gde-tab tbody tr', has_text='DAL200').inner_text() and 'Test tier 2' in page.locator('.gde-tab tbody tr', has_text='ACA102').inner_text())
    # photo (mocked server reading)
    page.locator('.gde-fsm input[type=file]').first.set_input_files(files=[{'name': 'fsm.png', 'mimeType': 'image/png', 'buffer': PNG}])
    check('Picking a photo never sends it', not ocr_providers and 'OpenAI' in page.locator('[data-ge-ocr]').inner_text())
    page.locator('[data-ge-ocr]').click()
    page.locator('.gde-fsm .note', has_text='Rows read').wait_for(timeout=10000)
    check('Send to OpenAI submits a single photo',ocr_providers==['openai'])
    check('A photo is read on the server and its rows appended', 'POE500' in page.locator('.gde-paste').input_value() and page.locator('.gde-paste').input_value().count('ACID') == 1 and 'Rows read: 1' in page.locator('.gde-fsm').inner_text())
    check('The photo row joins the evaluation (4 captured, total ≥ 110)', captured(page) == 4 and kpi(page, 'total') == '≥ 110', (captured(page), kpi(page, 'total')))
    sels.nth(2).select_option('ignore'); time.sleep(.3)
    check('Without DCENTR: warned', 'No DCENTR column' in page.locator('.gde').inner_text())
    sels.nth(2).select_option('center'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('Report ready to copy: arrivals, captured, the division, the impact', rep.startswith('CYYZ GDP evaluation — ') and 'Source: FSM list' in rep and 'FSM list only' not in rep and 'Arrivals in the period: 5 · captured (in scope): 4' in rep
          and 'Total program delay: at least 110 min ÷ 4 captured flights = average at least 27.5 min' in rep and ' · maximum 60 min (DAL200)' in rep and 'Impact: at least Moderate' in rep, rep[:400])
    with page.expect_download() as dl:
        page.get_by_role('button', name='Download CSV').click()
    check('CSV download', dl.value.suggested_filename.startswith('CYYZ-gdp-evaluation-'))
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Pasted table and choices kept after reload', 'ACA101' in page.locator('.gde-paste').input_value() and captured(page) == 4)
    page.screenshot(path='docs/screenshots/demand-gdp-evaluation.png')
    ctx.close()

    ctx, page = new_page(lang='fr', ocr=(501, {'configured': False, 'error': 'x'}))
    page.locator('.gde-fsm input[type=file]').first.set_input_files(files=[{'name': 'fsm.png', 'mimeType': 'image/png', 'buffer': PNG}])
    page.locator('[data-ge-ocr]').click()
    page.locator('.gde-fsm .note').wait_for(timeout=10000)
    check('No fallback occurs for an unavailable provider',ocr_providers==['openai','openai'])
    check('Photo reading not configured: said plainly (French)', 'OpenAI n’est pas configuré' in page.locator('.gde-fsm').inner_text() and 'Collez plutôt' in page.locator('.gde-fsm').inner_text())
    ftxt = page.locator('.gde').inner_text()
    check('French labels', page.get_by_role('tab', name='Évaluation de GDP').count() == 1 and 'Période évaluée' in ftxt and 'Arrivées et retards du programme' in ftxt and 'La liste d’arrivées de la FAA n’est pas utilisée ici' in ftxt, ftxt[:900].replace(chr(10), ' | '))
    ctx.close()

    # 1.31: typed program times, typed evaluation period, AAR for the period (whole or by hour)
    ctx, page = new_page()
    step1, step2 = page.locator('.gde-step').nth(0), page.locator('.gde-step').nth(1)
    st_in, en_in = page.locator('[data-tf=start] input'), page.locator('[data-tf=end] input')
    check('Program start and end are typed fields with their day', st_in.count() == 1 and en_in.count() == 1 and page.locator('[data-tf=start] select option').count() >= 4 and re.fullmatch(r'\d{4}', st_in.input_value()), st_in.input_value() if st_in.count() else None)
    st_in.fill('1415'); st_in.press('Enter'); time.sleep(.3)
    en_in.fill('1859'); en_in.press('Enter'); time.sleep(.3)
    check('Any minute: start 1415, end typed 1859 is read as until 1900 (shown as typed)', st_in.input_value() == '1415' and en_in.input_value() == '1859' and page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.gdpEval.CYYZ.end").endswith('T19:00:00.000Z'), (st_in.input_value(), en_in.input_value()))
    st_in.fill('2575'); st_in.press('Enter'); time.sleep(.2)
    check('An unreadable time is refused with a hint, the value kept', 'HHMM' in page.locator('[data-tf=start]').inner_text() and st_in.get_attribute('aria-invalid') == 'true')
    st_in.press('Escape'); time.sleep(.2)
    en_in.fill('01/1400'); en_in.press('Enter'); time.sleep(.2)
    check('An end before the start (same day given) is refused; Escape restores', 'after the start' in page.locator('[data-tf=end]').inner_text() and en_in.get_attribute('aria-invalid') == 'true')
    en_in.press('Escape'); time.sleep(.2)
    page.locator('[data-ge-rate]').fill('34'); time.sleep(.3)
    fr, to = page.locator('[data-tf=from] input'), page.locator('[data-tf=to] input')
    check('The period has typed From/To fields, filled by the preset (previous hour 1700–1759)', fr.input_value() == '1700' and to.input_value() == '1759' and page.get_by_role('radio', name=re.compile('Previous hour')).get_attribute('aria-checked') == 'true', (fr.input_value(), to.input_value()))
    grid = step1.locator('[data-ge-aar] label')
    glabels = lambda: [x.inner_text() for x in grid.locator('span').all()]
    gvals = lambda: [x.input_value() for x in grid.locator('input').all()]
    ap = page.locator('[data-ge-aar-period]')
    check('Step 1: an AAR for each hour of the program (1415Z–1859Z), all at the program rate 34', glabels() == ['1415Z', '1500Z', '1600Z', '1700Z', '1800Z'] and gvals() == ['34'] * 5, (glabels(), gvals()))
    check('Step 2 shows the AAR of the evaluated period, taken from the program', ap.inner_text().startswith('AAR for 1700Z–1759Z: 34') and step2.locator('input[type=number]').count() == 0, ap.inner_text())
    grid.nth(3).locator('input').fill('28'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    aark = page.locator('[data-ge-kpi=aar]').inner_text()
    chip = page.locator('.gde-h').filter(has=page.locator('span', has_text=re.compile(r'^1700Z$')))
    check('1700Z set to 28 in the program: the period AAR, the report, the AAR tile and the hour strip follow', ap.inner_text().startswith('AAR for 1700Z–1759Z: 28') and rep.split(chr(10))[0].endswith('(by arrival time) · AAR 28') and '28' in aark and '≈ 28 arrivals' in aark and 'chg' in chip.get_attribute('class') and chip.locator('small').inner_text() == '28', (rep.split(chr(10))[0], aark))
    fr.fill('1630'); fr.press('Enter'); time.sleep(.3)
    to.fill('1715'); to.press('Enter'); time.sleep(.3)
    check('Typing the period makes it custom, to the minute', 'Evaluating 1630Z–1714Z' in step2.inner_text() and page.get_by_role('radio', name='Custom').get_attribute('aria-checked') == 'true', step2.inner_text()[:200])
    check('A period across two hours with different AARs: both, with their times', ap.inner_text().startswith('AAR for 1630Z–1714Z: 1630Z–1659Z 34, 1700Z–1714Z 28'), ap.inner_text())
    page.locator('[data-ge-rate]').fill('30'); time.sleep(.3)
    check('A new program rate fills the hours without their own AAR; 1700Z keeps 28', gvals() == ['30', '30', '30', '28', '30'], gvals())
    page.get_by_role('button', name=re.compile(r'All hours back to 30')).click(); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('"All hours back to 30": every hour at the program rate', gvals() == ['30'] * 5 and ' · AAR 30' in rep.split(chr(10))[0] and '≈ 23 arrivals' in page.locator('[data-ge-kpi=aar]').inner_text(), rep.split(chr(10))[0])
    grid.nth(3).locator('input').fill('25'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('An hour changed inside the period is written as runs', 'AAR 1630Z–1659Z 30, 1700Z–1714Z 25' in rep.split(chr(10))[0] and '25–30' in page.locator('[data-ge-kpi=aar]').inner_text(), rep.split(chr(10))[0])
    chip_of = lambda lab: page.locator('.gde-h').filter(has=page.locator('span', has_text=re.compile('^' + lab + '$')))
    chip_of('1800Z').click(); time.sleep(.3)
    a = 'Evaluating 1630Z–1859Z' in step2.inner_text()
    chip_of('1600Z').click(); time.sleep(.3)
    b2 = 'Evaluating 1700Z–1859Z' in step2.inner_text()
    chip_of('1415Z').click(); time.sleep(.3)
    check('Hour strip: the next hour extends, an end hour shrinks, another hour is evaluated alone (clipped to the program)', a and b2 and 'Evaluating 1415Z–1459Z' in step2.inner_text() and fr.input_value() == '1415' and to.input_value() == '1459', (a, b2, step2.inner_text()[:160]))
    page.get_by_role('radio', name='Since GDP start').click(); time.sleep(.3)
    log = page.locator('.gde details').first
    check('The hourly log shows each hour\'s AAR, changed ones marked', log.locator('tbody tr').first.locator('td').first.inner_text().startswith('1415Z') and log.locator('td.changed').count() == 1)
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Program and its AARs kept after reload, and said so', page.locator('[data-tf=start] input').input_value() == '1415' and gvals() == ['30', '30', '30', '25', '30'] and step1.locator('[data-ge-aar] label.changed').count() == 1
          and page.locator('[data-ge-prog]').inner_text().startswith('Kept on this device since 1805Z'), page.locator('[data-ge-prog]').inner_text())
    page.get_by_role('button', name=re.compile(r'All hours back to 30')).click(); time.sleep(.3)
    check('"All hours back to" puts every hour back to the program rate', step1.locator('[data-ge-aar] label.changed').count() == 0 and ' · AAR 30' in page.locator('.gde-report').input_value().split(chr(10))[0])
    ctx.close()

    # an FSM "Arrivals" list: type-prefixed times (A01/1709), an ETA column, no CTA (invented flights)
    dd = prev.strftime('%d')
    ARR = '\n'.join([
        'ACID\tTYPE\tETD\tETA\tDCENTR\tORIG\tDEST\tProgramDelay',
        f'TST11\tB738\tA{dd}/{hh(-64)}\tA{dd}/{hh(9)}\tCZU\tCYOW\tCYYZ\t28',
        f'TST12\tA320\tA{dd}/{hh(-200)}\tA{dd}/{hh(1)}\tZLA\tKLAX\tCYYZ\t0',
        f'TST13\tDH8D\tA{dd}/{hh(-57)}\tA{dd}/{hh(12)}\tCZY\tCYTZ\tCYYZ\t18',
    ])
    ctx, page = new_page()
    page.locator('.gde-paste').fill(ARR); time.sleep(.4)
    page.get_by_role('radio', name=re.compile(r'Previous hour')).click(); time.sleep(.4)
    page.locator('.gdp-form select').nth(2).select_option('Test tier 2'); time.sleep(.4)
    sels = page.locator('.gde-map thead select')
    rct = page.locator('[data-ge-recap]').inner_text() if page.locator('[data-ge-recap]').count() else ''
    check('FSM arrivals list (A-prefixed times, no CTA): columns recognised and the period taken by arrival time',
          [sels.nth(i).input_value() for i in range(sels.count())] == ['acid', 'type', 'etd', 'eta', 'center', 'origin', 'ignore', 'delay'] and 'selected by arrival time' in page.locator('.gde').inner_text(), [sels.nth(i).input_value() for i in range(sels.count())])
    check('…its flights are evaluated: 3 arrivals, 46 min ÷ 3 = 15.3, maximum 28 min (TST11)', page.locator('.gde-tab tbody tr').count() == 3 and maths(page) == (46, 3, 15.3) and '28 min' in rct and 'TST11' in rct, rct.replace('\n', ' | '))
    ctx.close()

    # the FSM list only (1.53): no FAA source anywhere; the arrivals-vs-rate table counts from the FSM list
    ctx, page = new_page()
    page.locator('.gde-paste').fill(FSM); time.sleep(.5)
    check('No FAA arrival list offered anywhere on the page', page.get_by_role('radio', name=re.compile('FAA')).count() == 0 and 'FAA arrival list (Vigie)' not in page.locator('.gde').inner_text())
    page.locator('summary', has_text='Arrivals vs program rate').click(); time.sleep(.3)
    vs = page.locator('details', has=page.locator('summary', has_text='Arrivals vs program rate'))
    first = [c.strip() for c in vs.locator('tbody tr').first.locator('td').all_inner_texts()]
    check('"Arrivals vs program rate (FSM list)": hour 1800Z counts WJA400 (CTA 1810) from the FSM list', first[:3] == ['1800Z', '48', '1'] and 'From the FSM list' in vs.inner_text(), first)
    ctx.close()
    # an evaluation stored before (FAA list chosen) uses the FSM list
    ctx, page = new_page()
    page.evaluate("(() => { const v = JSON.parse(localStorage.getItem('vigie.v1')); v.state.prefs.gdpEval = { CYYZ: { start: '2026-12-01T18:00:00.000Z', end: '2026-12-01T22:00:00.000Z', rate: 48, byHour: {}, tier: 'Test tier 1', scopeText: 'CZY CZU ZNY', source: 'aadc', fsmText: '', hasHeader: true, mapping: null, period: 'prev', from: '2026-12-01T17:00:00.000Z', to: '2026-12-01T18:00:00.000Z', by: 'arr', v: 2, delays: {}, emptyAsZero: false, overrides: {} } }; localStorage.setItem('vigie.v1', JSON.stringify(v)); })()")
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('An evaluation stored with the FAA list opens on the FSM list (paste box, nothing listed yet)', page.locator('.gde-paste').count() == 1 and 'No FSM list yet' in page.locator('[data-ge-norows]').inner_text())
    ctx.close()

    # ---------------------------------------------------------------- "Clear all": everything entered goes, the page starts fresh
    ctx, page = new_page()
    page.locator('.gdp-form select').nth(2).select_option('Test tier 1'); time.sleep(.3)
    page.locator('.gde-paste').fill(FSM); time.sleep(.4)
    box = page.locator('.gde-tab tbody tr.in').first.locator('input[data-dly]')
    box.fill('88'); box.press('Enter'); time.sleep(.3)
    page.locator('.gde-tab tbody tr.in').first.locator('input[type=checkbox]').uncheck(); time.sleep(.3)
    rate = page.locator('.gdp-form input[type=number]').first
    rate.fill('33'); time.sleep(.3)
    rep_box = page.locator('.gde-report'); rep_box.fill('my own words'); time.sleep(.2)
    btn = page.locator('[data-ge-clear]')
    check('A "Clear all" button sits at the top of the evaluation', btn.count() == 1 and btn.inner_text().strip() == 'Clear all' and page.locator('.gde > *').first.locator('[data-ge-clear]').count() == 1)
    btn.click(); time.sleep(.2)
    ask = page.locator('[data-ge-clear-ask]')
    at = ask.inner_text() if ask.count() else ''
    check('It asks first, and says what goes and what stays (the program)', 'Clear the CYYZ evaluation?' in at and 'The program (times, scope, AARs) is kept' in at and 'the FSM list' in at and 'the delays you typed' in at, at)
    check('Demonstration data: no arrival history to erase is offered', ask.locator('input[type=checkbox]').count() == 0)
    ask.get_by_role('button', name='Cancel').click(); time.sleep(.2)
    check('Cancel keeps everything', page.locator('[data-ge-clear-ask]').count() == 0 and 'ACA101' in page.locator('.gde-paste').input_value() and rate.input_value() == '33'
          and page.locator('.gde-tab .tag', has_text='manual').count() == 1 and 'Delays typed by hand' not in rep_box.input_value() and rep_box.input_value() == 'my own words')
    btn.click(); page.locator('[data-ge-clear-do]').click(); time.sleep(.5)
    rep = page.locator('.gde-report').input_value()
    check('Clear all: FSM list, typed delay, manual tick, period and edited report are gone; the program (rate 33) is kept',
          page.locator('.gde-paste').input_value() == '' and page.locator('.gde-tab .tag', has_text='manual').count() == 0 and page.locator('.gde-tab [data-fig="typed"]').count() == 0
          and rate.input_value() == '33' and page.get_by_role('radio', name=re.compile(r'Previous hour')).get_attribute('aria-checked') == 'true'
          and rep.startswith('CYYZ GDP evaluation — ') and 'my own words' not in rep
          and page.locator('.gde-tab tbody tr td.mono b').count() == 0 and 'No FSM list yet' in page.locator('[data-ge-norows]').inner_text()
          and page.locator('[data-ge-clear-ask]').count() == 0, (rate.input_value(), rep[:120]))
    check('…it says so', page.locator('[data-ge-cleared]').count() == 1 and 'Cleared' in page.locator('[data-ge-cleared]').inner_text())
    st_form = page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.gdpEval.CYYZ")
    check('…the program is kept as entered; nothing else is', st_form['rate'] == 33 and st_form.get('programAt') and st_form['fsmText'] == '' and st_form['delays'] == {} and st_form['overrides'] == {} and st_form['byHour'] == {}, st_form)
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('…and it stays so after a reload', page.locator('.gde-paste').input_value() == '' and page.locator('.gdp-form input[type=number]').first.input_value() == '33' and page.locator('.gde-tab .tag', has_text='manual').count() == 0)
    ctx.close()

    # live mode (FAA list answered locally with invented flights): the arrival history Vigie recorded can be erased too, only when asked
    fl = lambda acid, orig, ctr, dep, arr: {'acid': acid, 'type': 'B738', 'origin': orig, 'airline': acid[:3], 'center': ctr, 'etd': f'A01/{dep}', 'eta': f'A01/{arr}',
                                           'etdIso': f'2026-12-01T{dep[:2]}:{dep[2:]}:00Z', 'etaIso': f'2026-12-01T{arr[:2]}:{arr[2:]}:00Z'}
    LIVE = {'generatedAt': '2026-12-01T18:04:00Z', 'airports': {'CYYZ': {'ok': True, 'covered': True, 'fetchedAt': '2026-12-01T18:04:00Z', 'data': {
        'icao': 'CYYZ', 'updated': '2026-12-01T18:00:00.000Z', 'control': 'No GDP', 'defaultAar': 48, 'rates': [], 'totalFlights': 2, 'cancelled': 0, 'fixes': [],
        'buckets': [{'start': '2026-12-01T17:30:00Z', 'status': {'arrived': 2, 'active': 0, 'departing': 0, 'pastDept': 0, 'edct': 0, 'irregular': 0}, 'raw': {'Arrived': 2}, 'total': 2, 'fix': {}, 'center': {},
                     'flights': [fl('TST101', 'CYOW', 'CZU', '1640', '1735'), fl('TST102', 'KJFK', 'ZNY', '1630', '1745')]}]}}}}
    # Opening a missing database creates it without the application's object store.
    IDB = """async () => {
      if (!(await indexedDB.databases()).some(db => db.name === 'keyval-store')) return null;
      return new Promise(res => { const r = indexedDB.open('keyval-store'); r.onerror = () => res(-1);
      r.onsuccess = () => { try { const g = r.result.transaction('keyval').objectStore('keyval').get('vigie.etalog.CYYZ'); g.onsuccess = () => res(g.result ? Object.keys(g.result.log).length : null); g.onerror = () => res(-2); } catch (e) { res(-3); } finally { r.result.close(); } }; });
    }"""
    ctx, page = new_page(demo=False, demand=LIVE)
    page.wait_for_function('async () => await (' + IDB + ')() === 2', timeout=15000)
    check('Live: Vigie still records the FAA list for the GDP model (2 flights in this device\'s history), but the evaluation lists nothing until an FSM list is given',
          page.evaluate(IDB) == 2 and page.locator('.gde-tab tbody tr td.mono b').count() == 0 and 'No FSM list yet' in page.locator('[data-ge-norows]').inner_text(), page.evaluate(IDB))
    page.locator('[data-ge-clear]').click(); time.sleep(.2)
    check('Live: Clear all no longer offers to erase that history', page.locator('[data-ge-clear-ask] input[type=checkbox]').count() == 0)
    page.locator('[data-ge-clear-do]').click(); time.sleep(.5)
    check('…and leaves it alone', page.evaluate(IDB) == 2, page.evaluate(IDB))
    ctx.close()

    # ---------------------------------------------------------------- the program kept until a new one (1.54); an invented advisory
    ADV = '\n'.join(['ATCSCC ADVZY 078 CYYZ/CZY 12/01/2026 CDM GROUND DELAY PROGRAM', 'CTL ELEMENT: CYYZ', 'ELEMENT TYPE: APT', 'ADL TIME: 1745Z',
                     'DELAY ASSIGNMENT MODE: UDP', 'ARRIVALS ESTIMATED FOR: 01/1800Z - 01/2159Z', 'PROGRAM RATE: 36/36/40/44',
                     'DEP FACILITIES INCLUDED: (1STTIER) CZY CZU ZNY', 'DELAY LIMIT: 180'])
    ctx, page = new_page()
    step1 = page.locator('.gde-step').nth(0)
    gvals = lambda: [x.input_value() for x in step1.locator('[data-ge-aar] input').all()]
    prog = lambda: page.locator('[data-ge-prog]').inner_text()
    check('Before anything is entered: the page says the program will be kept', 'Enter the program once' in prog(), prog())
    page.locator('[data-ge-adv-open]').click()
    ta = page.locator('[data-ge-adv] textarea')
    ta.fill('ATCSCC ADVZY 001 DCC OPERATIONS PLAN\nnothing'); page.locator('[data-ge-adv-apply]').click(); time.sleep(.2)
    check('Something that is not a GDP advisory is refused, plainly', 'Not read as a GDP advisory' in page.locator('[data-ge-adv]').inner_text())
    ta.fill(ADV.replace('CYYZ', 'CYUL')); page.locator('[data-ge-adv-apply]').click(); time.sleep(.2)
    check('An advisory for another airport is refused', 'This advisory is for CYUL; this evaluation is for CYYZ' in page.locator('[data-ge-adv]').inner_text())
    ta.fill(ADV); page.locator('[data-ge-adv-apply]').click(); time.sleep(.5)
    check('The advisory sets the program: 1800Z–2159Z, AAR 36/36/40/44 by hour, its tier', page.locator('[data-tf=start] input').input_value() == '1800' and page.locator('[data-tf=end] input').input_value() == '2159'
          and page.locator('[data-ge-rate]').input_value() == '36' and gvals() == ['36', '36', '40', '44'] and page.locator('.gdp-form select').nth(2).input_value() == 'Test tier 1' and page.locator('[data-ge-adv]').count() == 0, gvals())
    check('…and says it is kept, from which advisory', prog() == 'Kept on this device since 1805Z — until you start a new program. Set from advisory 078 (issued).', prog())
    page.locator('.gde-paste').fill(FSM_A); time.sleep(.3)
    page.locator('[data-ge-clear]').click(); page.locator('[data-ge-clear-do]').click(); time.sleep(.4)
    check('Clear all keeps the program (times, AARs, advisory)', gvals() == ['36', '36', '40', '44'] and page.locator('[data-tf=start] input').input_value() == '1800' and 'advisory 078' in prog() and page.locator('.gde-paste').input_value() == '')
    page.locator('.gde-paste').fill(FSM_A); time.sleep(.3)
    page.clock.set_fixed_time(datetime(2026, 12, 1, 22, 30, tzinfo=timezone.utc))
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    en = page.locator('[data-ge-ended]')
    check('Kept after a reload; once the program has ended, the page says so and how to enter the new one', gvals() == ['36', '36', '40', '44'] and en.count() == 1 and 'This program ended at 2159Z' in en.inner_text() and 'New program' in en.inner_text(), en.inner_text() if en.count() else '')
    page.locator('[data-ge-new]').click(); time.sleep(.2)
    ask = page.locator('[data-ge-new-ask]')
    check('"New program" asks first, and says the evaluation is kept', ask.count() == 1 and 'Start a new program for CYYZ?' in ask.inner_text() and 'The evaluation (FSM list, typed delays) is kept' in ask.inner_text())
    ask.get_by_role('button', name='Cancel').click(); time.sleep(.2)
    check('Cancel keeps the program', gvals() == ['36', '36', '40', '44'])
    page.locator('[data-ge-new]').click(); page.locator('[data-ge-new-do]').click(); time.sleep(.4)
    check('New program: an empty program at the current hour (2200Z–0159Z, AAR 48), not from the advisory; the FSM list is kept',
          page.locator('[data-tf=start] input').input_value() == '2200' and page.locator('[data-tf=end] input').input_value() == '0159' and set(gvals()) == {'48'} and 'Enter the program once' in prog()
          and page.locator('[data-ge-ended]').count() == 0 and 'TST301' in page.locator('.gde-paste').input_value(), (page.locator('[data-tf=start] input').input_value(), gvals(), prog()))
    page.locator('[data-ge-rate]').fill('40'); time.sleep(.3)
    check('A program typed by hand is kept too', prog().startswith('Kept on this device since 2230Z') and set(gvals()) == {'40'}, prog())
    ctx.close()

    # ---------------------------------------------------------------- a tier with sub-tiers: the base and what each sub-tier adds (invented tiers)
    FAM = {'configured': True, 'tiers': {'CYYZ': [
        {'name': 'Test tier 1', 'scope': 'CZY CZU'},
        {'name': 'Test tier 2', 'scope': 'CZY CZU ZNY'},
        {'name': 'Test tier 2.10', 'scope': 'CZY CZU ZNY ZOB ZBW CZM ZDC'},
        {'name': 'Test tier 2.1', 'scope': 'CZY CZU ZNY ZOB'},
        {'name': 'Test tier 2.2', 'scope': 'CZY CZU ZNY ZOB ZBW CZM'},
        {'name': 'ALL', 'scope': 'ALL'}]}}
    ctx, page = new_page(tiers=FAM)
    sel = page.locator('.gdp-form select').nth(2)
    bu = page.locator('[data-tier-bu]')
    steps = lambda: [' '.join(x.split()) for x in bu.locator('.tier-bu-step').all_inner_texts()]
    ins = lambda: bu.locator('.tier-bu-step.in').evaluate_all('els => els.map(e => e.dataset.step)')
    sel.select_option('Test tier 1'); time.sleep(.3)
    check('A tier without sub-tiers shows no build-up', bu.count() == 0)
    sel.select_option('Test tier 2'); time.sleep(.3)
    check('Tier 2 selected: its facilities, then what each sub-tier adds, in order (2.2 before 2.10)',
          steps() == ['Test tier 2 CZY CZU ZNY', '2.1 + ZOB', '2.2 + ZBW CZM', '2.10 + ZDC'], steps())
    check('…only the base is highlighted, and it is said to be the base', ins() == ['Test tier 2'] and 'Test tier 2 = the base' in bu.locator('[data-tier-sum]').inner_text(), (ins(), bu.locator('[data-tier-sum]').inner_text()))
    sel.select_option('Test tier 2.2'); time.sleep(.3)
    check('Tier 2.2 selected: "Test tier 2.2 = Test tier 2 + ZOB ZBW CZM"; base, 2.1 and 2.2 highlighted, 2.10 not',
          ' '.join(bu.locator('[data-tier-sum]').inner_text().split()) == 'Test tier 2.2 = Test tier 2 + ZOB ZBW CZM' and ins() == ['Test tier 2', 'Test tier 2.1', 'Test tier 2.2']
          and bu.locator('.tier-bu-step[aria-pressed=true]').get_attribute('data-step') == 'Test tier 2.2', (bu.locator('[data-tier-sum]').inner_text(), ins()))
    bu.locator('.tier-bu-step[data-step="Test tier 2.10"]').click(); time.sleep(.4)
    check('Tapping a step selects that tier: scope list and facilities follow', sel.input_value() == 'Test tier 2.10' and page.locator('.gdp-scope textarea').input_value() == 'CZY CZU ZNY ZOB ZBW CZM ZDC'
          and len(ins()) == 4 and 'Test tier 2 + ZOB ZBW CZM ZDC' in ' '.join(bu.locator('[data-tier-sum]').inner_text().split()), (sel.input_value(), page.locator('.gdp-scope textarea').input_value()))
    check('No page overflow with the build-up shown', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') == 0)
    ctx.close()
    ctx, page = new_page(lang='fr', tiers=FAM)
    page.locator('.gdp-form select').nth(2).select_option('Test tier 2.1'); time.sleep(.3)
    ft = page.locator('[data-tier-bu]').inner_text()
    check('French build-up', 'Test tier 2.1 = Test tier 2 + ZOB' in ' '.join(ft.split()) and 'Chaque palier montre ce que ce sous-tier ajoute au précédent' in ft, ft)
    ctx.close()

    # ---------------------------------------------------------------- period typed by hand (1.51): an "until" end keeps its day; 2330→0059 is the next morning
    ctx, page = new_page()
    page.get_by_role('radio', name='Custom').first.click(); time.sleep(.3)
    fr, to = page.locator('[data-tf="from"]'), page.locator('[data-tf="to"]')
    day = lambda el: el.locator('select').evaluate('s => s.options[s.selectedIndex].text')
    stored = lambda: page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.gdpEval.CYYZ")
    ptxt = lambda: page.locator('[data-ge-period]').inner_text()
    fr.locator('input').fill('1730'); fr.locator('input').press('Enter'); time.sleep(.3)
    fr.locator('select').select_option(label='Tue 1'); time.sleep(.3)
    ti = to.locator('input')
    for _ in range(3):
        ti.fill('2359'); ti.press('Enter'); time.sleep(.3)
    st_ = stored()
    check('"To (until) 2359" typed three times: same day as From, shown as 2359, period 1730Z–2359Z (it used to move one day each time)',
          day(fr) == 'Tue 1' and day(to) == 'Tue 1' and ti.input_value() == '2359' and st_['from'] == '2026-12-01T17:30:00.000Z' and st_['to'] == '2026-12-02T00:00:00.000Z'
          and ptxt().startswith('Evaluating 1730Z–2359Z') and page.locator('[data-ge-long]').count() == 0, (day(fr), day(to), ti.input_value(), st_['from'], st_['to'], ptxt()[:40]))
    fr.locator('input').fill('2330'); fr.locator('input').press('Enter'); time.sleep(.3)
    check('From 2330 with To 2359 the same day: 2330Z–2359Z', stored()['from'] == '2026-12-01T23:30:00.000Z' and stored()['to'] == '2026-12-02T00:00:00.000Z' and ptxt().startswith('Evaluating 2330Z–2359Z'), ptxt()[:40])
    ti.fill('0059'); ti.press('Enter'); time.sleep(.3)
    check('To 0059 after a start at 2330: the next morning, accepted, days written in the period',
          stored()['to'] == '2026-12-02T01:00:00.000Z' and day(to) == 'Wed 2' and ti.input_value() == '0059' and to.locator('.tf-bad').count() == 0 and ptxt().startswith('Evaluating Tue 1 2330Z – Wed 2 0059Z'), (stored()['to'], day(to), ptxt()[:50]))
    fr.locator('select').select_option(label='Mon 30'); time.sleep(.3)
    lw = page.locator('[data-ge-long]')
    check('A period longer than 24 h is said, with its days', lw.count() == 1 and 'This period lasts 26 h (Mon 30 2330Z – Wed 2 0059Z)' in lw.inner_text(), lw.inner_text() if lw.count() else '')
    ti.fill('2359'); ti.press('Enter'); time.sleep(.3)
    check('…typing 2359 then gives the same evening as the start (first 2359 after it)', stored()['to'] == '2026-12-01T00:00:00.000Z' and day(to) == 'Mon 30' and lw.count() == 0 and ptxt().startswith('Evaluating 2330Z–2359Z'), (stored()['to'], day(to)))
    fr.locator('select').select_option(label='Tue 1'); time.sleep(.3)
    ti.fill('2359'); ti.press('Enter'); time.sleep(.3)
    check('…and after moving the start to Tue 1, 2359 is Tue 1 2359', stored()['from'] == '2026-12-01T23:30:00.000Z' and stored()['to'] == '2026-12-02T00:00:00.000Z' and day(to) == 'Tue 1', (stored()['from'], stored()['to'], day(to)))
    to.locator('select').select_option(label='Mon 30'); time.sleep(.3)
    check('A day before the start is refused with a message, nothing changed', 'Must be after the start' in to.inner_text() and stored()['to'] == '2026-12-02T00:00:00.000Z', to.inner_text())
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('…kept after a reload', day(page.locator('[data-tf="to"]')) == 'Tue 1' and page.locator('[data-tf="to"] input').input_value() == '2359' and page.locator('[data-ge-period]').inner_text().startswith('Evaluating 2330Z–2359Z'))
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
