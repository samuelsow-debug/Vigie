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
    check('Hourly program log present', page.locator('.gde details').first.locator('tbody tr').count() >= 1)

    # FSM table
    page.get_by_role('radio', name='FSM table (official)').click(); time.sleep(.3)
    page.locator('.gde-paste').fill(FSM); time.sleep(.4)
    sels = page.locator('.gde-map thead select')
    check('Columns recognised (DCENTR, CTA, program delay)', [sels.nth(i).input_value() for i in range(sels.count())] == ['acid', 'origin', 'center', 'cta', 'delay', 'ctl'])
    page.get_by_role('radio', name=re.compile(r'Previous hour')).click(); time.sleep(.4)
    page.locator('.gde-step').first.locator('label.gdp-f', has_text='Scope').locator('select').select_option('Test tier 1'); time.sleep(.3)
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
    check('Report ready to copy', rep.startswith('CYYZ GDP evaluation — ') and 'Source: FSM table (official)' in rep and 'flights counted' in rep, rep[:120])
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

    # typed times (any minute) and AAR by hour
    ctx, page = new_page()
    st_in, en_in = page.locator('[data-tf=start] input'), page.locator('[data-tf=end] input')
    check('Program start and end are typed fields with their day', st_in.count() == 1 and en_in.count() == 1 and page.locator('[data-tf=start] select option').count() >= 4 and re.fullmatch(r'\d{4}', st_in.input_value()), st_in.input_value() if st_in.count() else None)
    st_in.fill('1415'); st_in.press('Enter'); time.sleep(.3)
    en_in.fill('1859'); en_in.press('Enter'); time.sleep(.3)
    check('Any minute: start 1415, end typed 1859 is read as until 1900', st_in.input_value() == '1415' and en_in.input_value() == '1900', (st_in.input_value(), en_in.input_value()))
    check('The day select keeps today', page.locator('[data-tf=start] select').evaluate('s => s.options[s.selectedIndex].text').endswith('1'))
    st_in.fill('2575'); st_in.press('Enter'); time.sleep(.2)
    check('An unreadable time is refused with a hint, the value kept', 'HHMM' in page.locator('[data-tf=start]').inner_text() and st_in.get_attribute('aria-invalid') == 'true')
    st_in.press('Escape'); time.sleep(.2)
    check('Escape restores it', st_in.input_value() == '1415' and page.locator('[data-tf=start] .tf-bad').count() == 0)
    en_in.fill('1400'); en_in.press('Enter'); time.sleep(.2)
    check('An end before the start is refused', 'after the start' in page.locator('[data-tf=end]').inner_text() and en_in.get_attribute('aria-invalid') == 'true')
    en_in.press('Escape'); time.sleep(.2)
    aar = page.locator('[data-ge-aar] input')
    labels = [x.inner_text() for x in page.locator('[data-ge-aar] label > span').all()]
    check('AAR by hour: one field per program hour, the first from 1415Z', aar.count() == 5 and labels[0] == '1415Z' and labels[1] == '1500Z', labels)
    base = aar.first.input_value()
    aar.nth(2).fill('30'); aar.nth(3).fill('30'); time.sleep(.3)
    rep = page.locator('.gde-report').input_value()
    check('Changed hours are marked and written in the report', page.locator('[data-ge-aar] label.changed').count() == 2 and f'AAR {base} (1600Z–1759Z 30)' in rep, rep.split(chr(10))[1])
    page.get_by_role('radio', name='Since GDP start').click(); time.sleep(.3)
    log = page.locator('.gde details').first
    check('The hourly log shows the AAR of each hour', log.locator('tbody tr').first.locator('td').first.inner_text().startswith('1415Z') and log.locator('td.changed').count() >= 1)
    page.get_by_role('radio', name='Custom').click(); time.sleep(.3)
    fr, to = page.locator('[data-tf=from] input'), page.locator('[data-tf=to] input')
    fr.fill('1630'); fr.press('Enter'); to.fill('1715'); to.press('Enter'); time.sleep(.3)
    check('Custom period typed to the minute', 'Evaluating 1630Z–1714Z' in page.locator('.gde').inner_text(), page.locator('.gde-step').nth(1).inner_text()[:160])
    page.locator('.gde-step').first.screenshot(path='/tmp/ge_step1.png')
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Typed times and hourly AAR kept after reload', page.locator('[data-tf=start] input').input_value() == '1415' and page.locator('[data-ge-aar] label.changed').count() == 2 and page.locator('[data-tf=from] input').input_value() == '1630')
    page.get_by_role('button', name=re.compile(r'All hours back to')).click(); time.sleep(.3)
    check('"All hours back" resets the AAR', page.locator('[data-ge-aar] label.changed').count() == 0 and f'AAR {base} ·' in page.locator('.gde-report').input_value())
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
