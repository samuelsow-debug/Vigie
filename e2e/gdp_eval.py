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
OCR_TEXT = 'ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY\n' + f'POE500\tCYUL\tCZU\t{hh(40)}\t20'
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(lang='en', ocr=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1100}, accept_downloads=True)
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time(now)
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(TIERS)))
        if ocr is not None:
            page.route('**/api/ocr', lambda r: r.fulfill(status=ocr[0], content_type='application/json', body=json.dumps(ocr[1])))
        st = {'state': {'prefs': {'lang': lang, 'view': 'demand', 'demo': True, 'demandSel': 'CYYZ', 'timeMode': 'utc', 'demandMode': 'eval'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
        return ctx, page
    counted = lambda page: int(page.locator('.gde-res .d-kpi').first.locator('b').inner_text())

    ctx, page = new_page(ocr=(200, {'configured': True, 'text': OCR_TEXT, 'complete': True, 'parts': 1}))
    check('"GDP evaluation" tab, with steps 1–4', page.get_by_role('tab', name='GDP evaluation').get_attribute('aria-selected') == 'true' and page.locator('.gde-step h3 .gde-n').count() == 4)
    check('Default source: delays measured by Vigie (AADC), demo flagged', page.get_by_role('radio', name='Measured by Vigie (AADC)').get_attribute('aria-checked') == 'true' and 'invented' in page.locator('.gde').inner_text())
    check('Previous hour offered with its times', page.get_by_role('radio', name=re.compile(r'Previous hour \(\d{4}Z–\d{4}Z\)')).count() == 1)
    page.get_by_role('radio', name='Since GDP start').click(); time.sleep(.5)
    c0 = counted(page)
    check('Since GDP start: measured delays counted, impact shown', c0 > 0 and page.locator('.gde-banner b').inner_text().strip() in ('Nil', 'Low', 'Moderate', 'High'), (c0, page.locator('.gde-banner').inner_text()))
    check('Every aircraft of the period listed; in-scope rows shaded', page.locator('.gde-tab tbody tr.in').count() >= c0 and page.locator('.gde-tab tbody tr').count() >= page.locator('.gde-tab tbody tr.in').count())
    row = page.locator('.gde-tab tbody tr.in').first
    row.locator('input[type=checkbox]').uncheck(); time.sleep(.3)
    check('Unticking a flight removes it and marks it manual', counted(page) == c0 - 1 and page.locator('.gde-tab .tag', has_text='manual').count() == 1)
    page.locator('.gde-tab tbody tr.manual input[type=checkbox]').check(); time.sleep(.3)
    check('Ticking it back clears the manual mark', counted(page) == c0 and page.locator('.gde-tab .tag', has_text='manual').count() == 0)
    aka = page.locator('.gde-tab [data-aka]')
    accs = [re.sub(r'^([A-Z]{3})0+(?=\d)', r'\1', r.split()[0]) for r in page.locator('.gde-tab tbody tr td.mono b').all_inner_texts()]
    check('A flight listed under two spellings of its call sign (leading zero) is one row, the other spelling noted',
          aka.count() == 1 and 'also listed as' in aka.inner_text() and len(accs) == len(set(accs)), (aka.count(), aka.all_inner_texts()))
    rc = page.locator('[data-ge-recap]')
    rct = rc.inner_text() if rc.count() else ''
    kp = page.locator('.gde-res .d-kpi')
    check('Recap under the list: arrivals in the period, in scope (highlighted), total delay, average, maximum, impact — same figures as above',
          rc.count() == 1 and all(w in rct for w in ['ARRIVALS IN THE PERIOD', 'IN SCOPE (HIGHLIGHTED)', 'TOTAL DELAY', 'AVERAGE DELAY', 'MAXIMUM DELAY', 'IMPACT'])
          and str(page.locator('.gde-tab tbody tr').count()) in rct and page.locator('.gde-banner b').inner_text().strip() in rct
          and kp.nth(1).locator('b').inner_text() + ' min' in rct, rct.replace('\n', ' | '))
    delays = lambda: [int(x) for x in page.locator('.gde-tab tbody tr.in td.num').all_inner_texts() if x.strip().isdigit()]
    page.get_by_role('radiogroup', name='Order').get_by_role('radio', name='Largest delay first').click(); time.sleep(.3)
    dl = delays()
    mxm = re.search(r'MAXIMUM DELAY\s+(\d+) min', page.locator('[data-ge-recap]').inner_text())
    check('"Largest delay first": counted flights lead, largest first, and the recap maximum is the first row',
          len(dl) >= 1 and dl == sorted(dl, reverse=True) and 'in' in (page.locator('.gde-tab tbody tr').first.get_attribute('class') or '') and mxm is not None and int(mxm.group(1)) == dl[0], (dl[:5], mxm.group(0) if mxm else None))
    page.get_by_role('radiogroup', name='Order').get_by_role('radio', name='By time').click(); time.sleep(.2)
    check('Hourly program log present', page.locator('.gde details').first.locator('tbody tr').count() >= 1)

    # FSM table
    page.get_by_role('radio', name='FSM table (official)').click(); time.sleep(.3)
    page.locator('.gde-paste').fill(FSM); time.sleep(.4)
    sels = page.locator('.gde-map thead select')
    check('Columns recognised (DCENTR, CTA, program delay)', [sels.nth(i).input_value() for i in range(sels.count())] == ['acid', 'origin', 'center', 'cta', 'delay', 'ctl'])
    page.get_by_role('radio', name=re.compile(r'Previous hour')).click(); time.sleep(.4)
    page.locator('.gdp-form select').nth(2).select_option('Test tier 1'); time.sleep(.3)
    t = page.locator('.gde-res').inner_text()
    check('Previous hour by CTA: 2 counted (CZU 30 + ZNY 60; CZE out of scope), total 90', counted(page) == 2 and '90' in page.locator('.gde-res .d-kpi').nth(1).inner_text(), t[:200])
    check('Missing delay reported for an in-scope flight', '1 in-scope flights have no program delay' in t)
    page.get_by_label('Count in-scope flights without a program delay as 0 min (e.g. exempt flights)').check(); time.sleep(.3)
    check('"Count as 0" adds it', counted(page) == 3)
    page.get_by_label('Count in-scope flights without a program delay as 0 min (e.g. exempt flights)').uncheck(); time.sleep(.2)
    check('Smallest tier shown per flight', 'Test tier 1' in page.locator('.gde-tab tbody tr', has_text='DAL200').inner_text() and 'Test tier 2' in page.locator('.gde-tab tbody tr', has_text='ACA102').inner_text())
    # photo (mocked server reading)
    page.locator('.gde-fsm input[type=file]').first.set_input_files(files=[{'name': 'fsm.png', 'mimeType': 'image/png', 'buffer': PNG}])
    page.locator('.gde-fsm .note', has_text='Rows read').wait_for(timeout=10000)
    check('A photo is read on the server and its rows appended', 'POE500' in page.locator('.gde-paste').input_value() and page.locator('.gde-paste').input_value().count('ACID') == 1 and 'Rows read: 1' in page.locator('.gde-fsm').inner_text())
    check('The photo row joins the evaluation', counted(page) == 3)
    sels.nth(2).select_option('ignore'); time.sleep(.3)
    check('Without DCENTR: warned', 'No DCENTR column' in page.locator('.gde').inner_text())
    sels.nth(2).select_option('center'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('Report ready to copy', rep.startswith('CYYZ GDP evaluation — ') and 'Source: FSM table (official)' in rep and 'flights counted' in rep and 'arrivals in the period' in rep and ' in scope · ' in rep and ' · maximum ' in rep, rep[:300])
    with page.expect_download() as dl:
        page.get_by_role('button', name='Download CSV').click()
    check('CSV download', dl.value.suggested_filename.startswith('CYYZ-gdp-evaluation-'))
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Pasted table and choices kept after reload', 'ACA101' in page.locator('.gde-paste').input_value() and counted(page) == 3)
    page.screenshot(path='docs/screenshots/demand-gdp-evaluation.png')
    ctx.close()

    ctx, page = new_page(lang='fr', ocr=(501, {'configured': False, 'error': 'x'}))
    page.get_by_role('radio', name='Tableau FSM (officiel)').click(); time.sleep(.3)
    page.locator('.gde-fsm input[type=file]').first.set_input_files(files=[{'name': 'fsm.png', 'mimeType': 'image/png', 'buffer': PNG}])
    page.locator('.gde-fsm .note').wait_for(timeout=10000)
    check('Photo reading not configured: said plainly (French)', 'ANTHROPIC_API_KEY' in page.locator('.gde-fsm').inner_text() and 'Collez plutôt' in page.locator('.gde-fsm').inner_text())
    check('French labels', page.get_by_role('tab', name='Évaluation de GDP').count() == 1 and 'Période évaluée' in page.locator('.gde').inner_text())
    ctx.close()

    # 1.31: typed program times, typed evaluation period, AAR for the period (whole or by hour)
    ctx, page = new_page()
    step1, step2 = page.locator('.gde-step').nth(0), page.locator('.gde-step').nth(1)
    st_in, en_in = page.locator('[data-tf=start] input'), page.locator('[data-tf=end] input')
    check('Program start and end are typed fields with their day', st_in.count() == 1 and en_in.count() == 1 and page.locator('[data-tf=start] select option').count() >= 4 and re.fullmatch(r'\d{4}', st_in.input_value()), st_in.input_value() if st_in.count() else None)
    st_in.fill('1415'); st_in.press('Enter'); time.sleep(.3)
    en_in.fill('1859'); en_in.press('Enter'); time.sleep(.3)
    check('Any minute: start 1415, end typed 1859 is read as until 1900', st_in.input_value() == '1415' and en_in.input_value() == '1900', (st_in.input_value(), en_in.input_value()))
    st_in.fill('2575'); st_in.press('Enter'); time.sleep(.2)
    check('An unreadable time is refused with a hint, the value kept', 'HHMM' in page.locator('[data-tf=start]').inner_text() and st_in.get_attribute('aria-invalid') == 'true')
    st_in.press('Escape'); time.sleep(.2)
    en_in.fill('1400'); en_in.press('Enter'); time.sleep(.2)
    check('An end before the start is refused; Escape restores', 'after the start' in page.locator('[data-tf=end]').inner_text() and en_in.get_attribute('aria-invalid') == 'true')
    en_in.press('Escape'); time.sleep(.2)
    step1.locator('input[type=number]').fill('34'); time.sleep(.3)
    fr, to = page.locator('[data-tf=from] input'), page.locator('[data-tf=to] input')
    check('The period has typed From/To fields, filled by the preset (previous hour 1700–1800)', fr.input_value() == '1700' and to.input_value() == '1800' and page.get_by_role('radio', name=re.compile('Previous hour')).get_attribute('aria-checked') == 'true', (fr.input_value(), to.input_value()))
    hours = page.locator('[data-ge-aar] label:not(.gde-whole)')
    check('One-hour period: a single AAR field at the program rate, no whole-period field', hours.count() == 1 and hours.first.locator('span').inner_text() == '1700Z' and hours.first.locator('input').input_value() == '34' and page.locator('[data-ge-aar] .gde-whole').count() == 0)
    hours.first.locator('input').fill('28'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    kpi = page.locator('[data-ge-kpi=aar]').inner_text()
    chip = page.locator('.gde-h').filter(has=page.locator('span', has_text=re.compile(r'^1700Z$')))
    check('Its AAR goes to the report, the AAR tile and the hour strip', rep.split(chr(10))[0].endswith('(by CTA) · AAR 28') and '28' in kpi and '≈ 28 arrivals' in kpi and 'chg' in chip.get_attribute('class') and chip.locator('small').inner_text() == '28', (rep.split(chr(10))[0], kpi))
    fr.fill('1630'); fr.press('Enter'); time.sleep(.3)
    to.fill('1715'); to.press('Enter'); time.sleep(.3)
    check('Typing the period makes it custom, to the minute', 'Evaluating 1630Z–1714Z' in step2.inner_text() and page.get_by_role('radio', name='Custom').get_attribute('aria-checked') == 'true', step2.inner_text()[:200])
    labels = [x.inner_text() for x in hours.locator('span').all()]
    whole = page.locator('[data-ge-aar] .gde-whole input')
    check('Two-hour period: one field per hour (1630Z, 1700Z) and a whole-period field left blank while they differ', labels == ['1630Z', '1700Z'] and whole.count() == 1 and whole.input_value() == '', labels)
    whole.fill('30'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('The whole-period AAR sets every hour of the period', [x.input_value() for x in hours.locator('input').all()] == ['30', '30'] and ' · AAR 30' in rep.split(chr(10))[0] and '≈ 23 arrivals' in page.locator('[data-ge-kpi=aar]').inner_text(), rep.split(chr(10))[0])
    hours.nth(1).locator('input').fill('25'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('An hour changed inside the period is written as runs', 'AAR 1630Z–1659Z 30, 1700Z–1714Z 25' in rep.split(chr(10))[0] and whole.input_value() == '' and '25–30' in page.locator('[data-ge-kpi=aar]').inner_text(), rep.split(chr(10))[0])
    chip_of = lambda lab: page.locator('.gde-h').filter(has=page.locator('span', has_text=re.compile('^' + lab + '$')))
    chip_of('1800Z').click(); time.sleep(.3)
    a = 'Evaluating 1630Z–1859Z' in step2.inner_text()
    chip_of('1600Z').click(); time.sleep(.3)
    b2 = 'Evaluating 1700Z–1859Z' in step2.inner_text()
    chip_of('1415Z').click(); time.sleep(.3)
    check('Hour strip: the next hour extends, an end hour shrinks, another hour is evaluated alone (clipped to the program)', a and b2 and 'Evaluating 1415Z–1459Z' in step2.inner_text() and fr.input_value() == '1415' and to.input_value() == '1500', (a, b2, step2.inner_text()[:160]))
    page.get_by_role('radio', name='Since GDP start').click(); time.sleep(.3)
    log = page.locator('.gde details').first
    check('The hourly log shows each hour\'s AAR, changed ones marked', log.locator('tbody tr').first.locator('td').first.inner_text().startswith('1415Z') and log.locator('td.changed').count() == 2)
    step2.screenshot(path='/tmp/ge_step2.png')
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Typed times and period AAR kept after reload', page.locator('[data-tf=start] input').input_value() == '1415' and page.locator('[data-ge-aar] label.changed').count() == 2)
    page.get_by_role('button', name=re.compile(r'Period back to 34')).click(); time.sleep(.3)
    check('"Period back to" puts the period\'s hours back to the program rate', page.locator('[data-ge-aar] label.changed').count() == 0 and ' · AAR 34' in page.locator('.gde-report').input_value().split(chr(10))[0])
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
    page.get_by_role('radio', name='FSM table (official)').click(); time.sleep(.3)
    page.locator('.gde-paste').fill(ARR); time.sleep(.4)
    page.get_by_role('radio', name=re.compile(r'Previous hour')).click(); time.sleep(.4)
    page.locator('.gdp-form select').nth(2).select_option('Test tier 2'); time.sleep(.4)
    sels = page.locator('.gde-map thead select')
    rct = page.locator('[data-ge-recap]').inner_text() if page.locator('[data-ge-recap]').count() else ''
    check('FSM arrivals list (A-prefixed times, no CTA): columns recognised and the period taken by ETA',
          [sels.nth(i).input_value() for i in range(sels.count())] == ['acid', 'type', 'etd', 'eta', 'center', 'origin', 'ignore', 'delay'] and 'selected by ETA' in page.locator('.gde').inner_text(), page.locator('.gde').inner_text()[:0] or [sels.nth(i).input_value() for i in range(sels.count())])
    check('…its flights are evaluated: 3 arrivals, total 46 min, maximum 28 min (TST11)', page.locator('.gde-tab tbody tr').count() == 3 and '46 min' in rct and '28 min' in rct and 'TST11' in rct, rct.replace('\n', ' | '))
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
