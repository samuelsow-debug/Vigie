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
    'crosswind': {'mats': {'dry': 24, 'wet': 14, 'lowVisSm': 2, 'lowVisRvrFt': 4000, 'ref': 'Test chart', 'text': ['x']}, 'airports': {}},
    'rules': {'spikeRecoveryMin': 15, 'holdMin': 9, 'holdMax': 19, 'apreqMaxDelayMin': 29, 'apreqMaxConstraintMin': 110, 'apreqLongAvgMin': 14, 'sustainedMin': 60,
              'advisoryAirports': ['CYYZ', 'CYUL'], 'delayReportMin': 10},
    'refs': {'aar': 'Test appendix', 'xw': 'Test chart', 'odm': 'Test ODM', 'apreq': 'Test APREQ', 'gs': 'Test GS', 'matrix': 'Test matrix'},
    'decisionFields': FIELDS, 'decisionFieldsFr': ['FR ' + f for f in FIELDS], 'factors': [], 'matrix': [], 'excerpts': {}}}
ANSWER = '## Bottom line\nTest answer from the mocked API: GDP recommended.\n## Watch\n- TAF amendment\n- Wind shift'

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(atfm=ATFM, lang='en', sel='CYYZ', assess=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1200})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.route('**/api/tiers?what=atfm', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(atfm)))
        page.route('**/api/tiers', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'configured': True, 'tiers': {'CYYZ': [['Test tier 1', 'CZY'], ['Test tier 2', 'ALL CANADA AND CONTINENTAL US']]}})))
        sent = []
        def on_assess(r):
            sent.append(json.loads(r.request.post_data or '{}'))
            if assess:
                r.fulfill(status=assess[0], content_type='application/json', body=json.dumps(assess[1]))
            else:
                r.fulfill(status=200, headers={'content-type': 'text/plain; charset=utf-8', 'x-vigie-model': 'claude-test', 'x-vigie-at': '2026-12-04T12:00:00Z', 'x-vigie-cached': '0'}, body=ANSWER)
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
    check('Configuration now matched from the ATIS', opt0 == 'From the ATIS: 06R/05 → 05', opt0)
    rows = page.locator('[data-cc-hours] tbody tr')
    head = [x.inner_text() for x in page.locator('[data-cc-hours] thead th').all()]
    check('Table columns: FSM AAR, manual range and planning AAR, demand', rows.count() == 6 and head[4:7] == ['AAR', 'MANUAL', 'PLANNING'] or head[4:7] == ['AAR', 'Manual', 'Planning'], head)
    r0 = [rows.first.locator('td').nth(i).inner_text() for i in range(9)]
    check('Planning AAR = FSM AAR capped at the top of the (mocked) manual range', r0[4].strip() == '48' and r0[5].strip() == '30–34' and r0[6].startswith('34') and 'manual top' in r0[6], r0)
    hl = page.locator('[data-cc-headline]').inner_text()
    check('One plain headline with the excess and the delay picture', re.search(r'(Sustained|Short) excess \d{4}Z–\d{4}Z: \d+ arrivals over the planning AAR', hl) and 'AAR 48 is above the manual’s 30–34' in hl and 'Ground Stop' not in hl, hl)
    check('Demonstration data: the briefing is not written on its own', len(sent) == 0 and 'not written automatically' in page.locator('[data-cc-brief]').inner_text())
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(900)
    body = sent[0] if sent else {}
    chk = body.get('check', {})
    check('"Write the briefing" posts the airport, language and the check — live data, hours, periods — and no manual text',
          body.get('icao') == 'CYYZ' and body.get('lang') == 'en' and body.get('fresh') is False and len(chk.get('hours', [])) == 6 and chk.get('metar', '').startswith('SPECI CYYZ')
          and 'fsmAar' in chk['hours'][0] and 'planAar' in chk['hours'][0] and 'excessPeriods' in chk and 'generatedAt' not in chk and 'excerpts' not in json.dumps(body), list(chk.keys()))
    bt = page.locator('[data-cc-brief-text]')
    check('The briefing shows as sections with headings and bullets', bt.count() == 1 and bt.locator('h4').count() == 2 and bt.locator('li').count() == 2 and 'GDP recommended' in bt.inner_text())
    cb = page.locator('[data-cc-brief]').inner_text()
    check('Signed as AI-written with the time, as advice; no model or Claude name shown', 'AI-written at 1200Z' in cb and 'claude' not in cb.lower(), cb[-200:])
    check('Copy and Rewrite offered', page.locator('[data-cc-copy]').count() == 1 and page.locator('[data-cc-ask]').inner_text().strip() == 'Rewrite')
    page.get_by_role('tab', name='GDP model').click(); page.wait_for_timeout(300)
    page.get_by_role('tab', name='Capacity check').click(); page.wait_for_timeout(500)
    check('Coming back shows the same briefing without asking again', len(sent) == 1 and page.locator('[data-cc-brief-text]').count() == 1)
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(800)
    check('"Rewrite" asks again, fresh', len(sent) == 2 and sent[1].get('fresh') is True)
    page.get_by_role('radiogroup', name='Hours').get_by_role('radio', name='3 h').click(); page.wait_for_timeout(300)
    check('Hours: 3', rows.count() == 3)
    sel.select_option('T-24'); page.wait_for_timeout(300)
    check('A row chosen by hand replaces the ATIS match', '24L/23' in rows.first.locator('td').nth(3).inner_text())
    sel.select_option(''); page.wait_for_timeout(300)
    page.get_by_role('radiogroup', name='Hours').get_by_role('radio', name='6 h').click(); page.wait_for_timeout(400)
    page.screenshot(path='docs/screenshots/demand-capacity-check.png', full_page=False)
    page.locator('.cc .disc summary', has_text='How this check works').click(); page.wait_for_timeout(200)
    ab = page.locator('.cc-about').inner_text()
    check('How it works: sources, FSM AAR rule, runways follow the wind, delays, AI provider', all(x in ab for x in ['TEST TABLE (invented)', 'Invented rates for the test.', 'else from the FSM AAR published by the FAA', 'Runways follow the wind', 'slot − ETA', 'When you request a briefing', 'OpenAI']) and 'Claude' not in ab)
    page.get_by_role('radiogroup', name='Winter-storm rates').get_by_role('radio', name='On').click(); page.wait_for_timeout(300)
    check('Winter-storm rates (in How it works) cap the manual range', '16–18*' in rows.first.locator('td').nth(5).inner_text(), rows.first.locator('td').nth(5).inner_text())
    page.get_by_role('radiogroup', name='Winter-storm rates').get_by_role('radio', name='Auto').click(); page.wait_for_timeout(200)
    page.reload(wait_until='networkidle'); page.wait_for_timeout(1000)
    check('The tab and the choices are kept after a reload', page.get_by_role('tab', name='Capacity check').get_attribute('aria-selected') == 'true' and page.locator('[data-cc-hours] tbody tr').count() == 6)
    ctx.close()

    ctx, page, sent = new_page(assess=(501, {'configured': False, 'error': 'The AI text is not set up: ANTHROPIC_API_KEY is not configured on the server.'}))
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(600)
    check('Without the API key the reason is shown and the headline still stands', 'OpenAI is not configured' in page.locator('[data-cc-brief]').inner_text() and page.locator('[data-cc-headline]').inner_text().strip() != '')
    ctx.close()

    ctx, page, sent = new_page(lang='fr')
    check('French: tab and columns', page.get_by_role('tab', name='Vérification de capacité').count() == 1 and 'MANUEL' in page.locator('[data-cc-hours] thead').inner_text().upper())
    page.locator('[data-cc-ask]').click(); page.wait_for_timeout(600)
    check('French: the briefing is requested in French', sent and sent[0].get('lang') == 'fr')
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
