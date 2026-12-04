"""Capacity check on demo data. /api/tiers?what=atfm is mocked with an INVENTED table (the ATFM Policy Manual's
tables stay sealed on the server, never in this repository), /api/ocr?what=assess with an invented answer.
Usage: python3 e2e/capacity_check.py [base_url]"""
import json, re, sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def row(i, kind, arr, dep, cells, use, note=''):
    return {'id': i, 'kind': kind, 'arr': arr, 'dep': dep, 'cells': dict(zip(['visual', 'vmc', 'imc', 'cat2', 'cat3'], cells)), 'cat23Raw': cells[3], 'use': use, 'note': note}
FIELDS = ['Date', 'Airport', 'Time Period', 'Constraints', 'Runway Configuration', 'AAR', 'Options', 'Demand > Capacity', 'Recommended TMI', 'Tier',
          'Program Rate', 'Airborne Holding', 'Start/End Time', 'Historical Pop-Up', 'Revision Probability', 'Hotline Activation']
ATFM = {'configured': True, 'data': {
    'source': 'TEST TABLE (invented)', 'rateNote': 'Invented rates for the test.',
    'airports': {
        'CYYZ': {'name': 'Toronto (test)', 'appendix': 'T', 'pages': '1', 'headers': {'visual': 'V', 'vmc': 'M', 'imc': 'I', 'cat23': 'C'},
                 'thresholds': {'visual': {'ceilFt': 4000, 'visSm': 5}, 'vmc': {'ceilFt': 2000, 'visSm': 3}},
                 'rows': [row('T-ARR2', 'dual', '06R/05', '05', ['30-34', '28-32', '26', '10', '8'], [{'a': ['06R', '05'], 'd': ['05']}]),
                          row('T-SINGLE', 'single', '05', '05', ['20', '20', '18', 'N/A', 'N/A'], [{'a': ['05'], 'd': ['05']}, {'a': ['06R'], 'd': ['06R']}]),
                          row('T-24', 'dual', '24L/23', '23', ['31', '29', '27', 'N/A', 'N/A'], [{'a': ['24L', '23'], 'd': ['23']}])],
                 'notes': ['Test note'], 'winter': [{'label': 'Test storm', 'aar': '16-18', 'kinds': ['dual', 'single']}]},
        'CYUL': {'name': 'Montréal (test)', 'appendix': 'T', 'pages': '2', 'headers': {'visual': 'V', 'vmc': 'M', 'imc': 'I', 'cat23': 'C'},
                 'thresholds': {'visual': {'ceilFt': 4000, 'visSm': 5}, 'vmc': {'ceilFt': 2000, 'visSm': 3}},
                 'rows': [row('U-2', 'offload', '06R/06L', '06L', ['40', '38', '34', 'N/A', 'N/A'], [{'a': ['06L', '06R'], 'd': ['06L']}])], 'notes': [], 'winter': []},
    },
    'crosswind': {'mats': {'dry': 24, 'wet': 14, 'lowVisSm': 1, 'lowVisRvrFt': 5000, 'ref': 'Test chart', 'text': ['x']}, 'airports': {}},
    'rules': {'spikeRecoveryMin': 15, 'holdMin': 9, 'holdMax': 19, 'apreqMaxDelayMin': 29, 'apreqMaxConstraintMin': 110, 'apreqLongAvgMin': 14, 'sustainedMin': 60,
              'advisoryAirports': ['CYYZ', 'CYUL'], 'delayReportMin': 10},
    'refs': {'aar': 'Test appendix', 'xw': 'Test chart', 'odm': 'Test ODM', 'apreq': 'Test APREQ', 'gs': 'Test GS', 'matrix': 'Test matrix'},
    'decisionFields': FIELDS, 'decisionFieldsFr': ['FR ' + f for f in FIELDS], 'factors': [], 'matrix': [], 'excerpts': {}}}
ANSWER = 'Situation\n- Test answer from the mocked API.\nOptions\n- Airborne holding first.'

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(atfm=ATFM, lang='en', sel='CYYZ', assess=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1100})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.route('**/api/tiers?what=atfm', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(atfm)))
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'configured': True, 'tiers': {'CYYZ': [['Test tier 1', 'CZY'], ['Test tier 2', 'ALL CONTINENTAL US AND CANADA']]}})))
        sent = []
        def on_assess(r):
            sent.append(json.loads(r.request.post_data or '{}'))
            st, body = assess or (200, {'configured': True, 'text': ANSWER, 'model': 'claude-test', 'at': '2026-12-04T12:00:00Z'})
            r.fulfill(status=st, content_type='application/json', body=json.dumps(body))
        page.route('**/api/ocr?what=assess', on_assess)
        st = {'state': {'prefs': {'lang': lang, 'view': 'demand', 'demo': True, 'demandSel': sel, 'timeMode': 'utc', 'demandMode': 'check'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); page.wait_for_timeout(1200)
        return ctx, page, sent

    ctx, page, sent = new_page()
    tab = page.get_by_role('tab', name='Capacity check')
    check('A "Capacity check" tab sits next to the GDP tabs, selected', tab.count() == 1 and tab.get_attribute('aria-selected') == 'true')
    sel = page.locator('[data-cc-row]')
    opt0 = sel.locator('option').first.inner_text()
    check('Configuration from the ATIS matched to the table row', opt0 == 'From the ATIS: 06R/05 → 05' and 'matches a table row' in page.locator('.cc-atis').inner_text(), opt0)
    rows = page.locator('[data-cc-hours] tbody tr')
    check('Six hours by default, each with weather, wind, manual rate, FAA rate, demand', rows.count() == 6 and all(rows.first.locator('td').nth(i).inner_text().strip() for i in range(6)), rows.first.inner_text().replace('\n', ' | '))
    cats = [rows.nth(i).locator('.cc-cat').inner_text() for i in range(rows.count())]
    check('Weather category from the METAR then the TAF', rows.first.locator('td').nth(1).inner_text().find('METAR') > 0 and rows.nth(2).locator('td').nth(1).inner_text().find('TAF') > 0, cats)
    rates = [rows.nth(i).locator('td').nth(3).locator('b').inner_text() for i in range(rows.count())]
    check('Rates come from the (mocked) table, not the FAA AAR', all(re.match(r'^(≤)?\d+(–\d+)?$|^—$', r) for r in rates) and any(r in ('30–34', '28–32', '26', '10', '8', '20', '18') for r in rates), rates)
    v = page.locator('[data-cc-verdict]')
    check('A verdict with the manual-based classification', v.count() == 1 and v.get_attribute('data-cc-verdict') in ('none', 'absorbed', 'holding', 'apreq', 'gdpLiberal', 'gdp', 'gs'), v.get_attribute('data-cc-verdict'))
    vt = v.inner_text()
    check('Verdict states holding (slot − ETA) and the APREQ test with the rules from the data', ('slot − ETA' in vt and ('≤ 29 min' in vt)) or v.get_attribute('data-cc-verdict') == 'none', vt[:300])
    dec = page.locator('[data-cc-decision]').inner_text()
    lines = dec.split('\n')
    check('TMI decision text: 16 fields from the data, airport and configuration filled', len(lines) == 16 and lines[1] == '• Airport: CYYZ' and lines[4].startswith('• Runway Configuration: 06R/05 / 05'), lines[:5])
    page.get_by_role('radiogroup', name='Hours').get_by_role('radio', name='3 h').click(); page.wait_for_timeout(300)
    check('Hours: 3', rows.count() == 3)
    sel.select_option('T-24'); page.wait_for_timeout(300)
    check('A row chosen by hand replaces the ATIS match', 'row chosen by you' in page.locator('.cc-atis').inner_text() and '24L/23 / 23' in page.locator('[data-cc-decision]').inner_text())
    sel.select_option(''); page.wait_for_timeout(300)
    page.get_by_role('radiogroup', name='Winter-storm rates').get_by_role('radio', name='On').click(); page.wait_for_timeout(300)
    r0 = rows.first.locator('td').nth(3).inner_text()
    check('Winter-storm rates cap the rate and say so', 'winter storm' in r0 and re.search(r'1[68]', r0), r0.replace('\n', ' | '))
    page.get_by_role('radiogroup', name='Winter-storm rates').get_by_role('radio', name='Auto').click(); page.wait_for_timeout(200)
    # Ask Claude
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(800)
    body = sent[0] if sent else {}
    chk = body.get('check', {})
    check('Ask Claude posts the airport, language and the check (live data, hours) — no manual text', body.get('icao') == 'CYYZ' and body.get('lang') == 'en' and len(chk.get('hours', [])) == 3 and chk.get('metar', '').startswith('SPECI CYYZ') and 'excerpts' not in json.dumps(body) and 'decisionFields' not in json.dumps(body), list(chk.keys()))
    ct = page.locator('[data-cc-claude-text]')
    check('Claude’s answer shown, labelled advisory with the model', ct.count() == 1 and 'Test answer from the mocked API.' in ct.inner_text() and 'Written by Claude (claude-test)' in page.locator('[data-cc-claude]').inner_text())
    page.get_by_role('radiogroup', name='Hours').get_by_role('radio', name='6 h').click(); page.wait_for_timeout(300)
    page.screenshot(path='docs/screenshots/demand-capacity-check.png', full_page=False)
    page.locator('.cc .disc summary', has_text='About this check').click(); page.wait_for_timeout(200)
    check('About: source, rate note and Vigie’s assumptions', all(x in page.locator('.cc').inner_text() for x in ['TEST TABLE (invented)', 'Invented rates for the test.', 'slot − ETA', 'Not modelled']))
    page.reload(wait_until='networkidle'); page.wait_for_timeout(1000)
    check('The tab and the hour choice are kept after a reload', page.get_by_role('tab', name='Capacity check').get_attribute('aria-selected') == 'true' and page.locator('[data-cc-hours] tbody tr').count() == 6)
    ctx.close()

    ctx, page, sent = new_page(assess=(501, {'configured': False, 'error': 'Claude is not set up: ANTHROPIC_API_KEY is not configured on the server.'}))
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(600)
    check('Without the API key the reason is shown', 'ANTHROPIC_API_KEY is not configured' in page.locator('[data-cc-claude]').inner_text())
    ctx.close()

    ctx, page, sent = new_page(lang='fr')
    check('French: tab and field labels (from the data)', page.get_by_role('tab', name='Vérification de capacité').count() == 1 and page.locator('[data-cc-decision]').inner_text().startswith('• FR Date:'))
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(600)
    check('French: Claude is asked in French', sent and sent[0].get('lang') == 'fr')
    ctx.close()

    ctx, page, sent = new_page(atfm={'configured': False})
    check('Without the sealed data: a clear note, no table', 'VIGIE_DATA_KEY' in page.locator('#demand').inner_text() and page.locator('[data-cc-hours]').count() == 0)
    ctx.close()

    ctx, page, sent = new_page(sel='CYVR')
    t = page.locator('#demand').inner_text()
    check('Airport without a table in the data: says which ones have one', 'gives arrival rates for CYUL, CYYZ only' in t)
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

ok = sum(1 for _, c in res if c)
print(f'\n{ok}/{len(res)} passed')
sys.exit(0 if ok == len(res) else 1)
