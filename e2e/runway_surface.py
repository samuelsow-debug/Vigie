"""Runway surface on the runway card (1.38): the RSC report decoded (dry, wet, contaminant), METAR guess, no report.
Demo data (CYUL dry 6/6/6) and invented RSC reports routed in place of /api/notam.
Usage: python3 e2e/runway_surface.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

RSC = {'CYUL': [
    {'rwy': '06L', 'codes': '5/5/5', 'desc': '100 PCT WET, 100 PCT WET, 100 PCT WET', 'validText': 'DEC 05 1400 - DEC 05 2200', 'sourceId': 'S0001/26'},
    {'rwy': '06R', 'codes': '3/5/3', 'desc': '30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/4IN DRY SNOW', 'remarks': '150FT WIDTH. CHEMICALLY TREATED AT 1430', 'sourceId': 'S0002/26'},
    {'rwy': '24L', 'codes': '2/2/2', 'desc': '100 PCT GRAVEL WINDROWS, 100 PCT GRAVEL WINDROWS, 100 PCT GRAVEL WINDROWS', 'sourceId': 'S0003/26'},
]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(demo=True, lang='en', notam=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        if notam is not None:
            page.route('**/api/notam**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'generatedAt': '2026-12-05T15:00:00Z', 'notams': [], 'removed': {'expired': [], 'cancelled': [], 'replaced': []}, 'rsc': notam, 'perSite': {}, 'parseErrors': []})))
        st = {'state': {'prefs': {'lang': lang, 'view': 'ops', 'demo': demo, 'airports': ['CYUL', 'CYYZ'], 'selected': 'CYUL', 'timeMode': 'utc'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
        return ctx, page

    def surf(page, icao):
        card = page.locator(f'#rw-{icao}')
        return card.locator('[data-surface]')

    # demo: CYUL in use 06L/06R, RSC dry on all runways
    ctx, page = new_page()
    s = surf(page, 'CYUL')
    txt = ' '.join(s.inner_text().split()) if s.count() else ''
    check('Runway card: "Surface" with the runways in use and what they are (same reading shown once)', txt == 'Surface 06L, 06R Dry 6/6/6', txt)
    check('Marked dry, from the RSC', [x.get_attribute('data-surf') for x in s.locator('[data-surf]').all()] == ['dry'] and all(x.get_attribute('data-surf-src') == 'rsc' for x in s.locator('[data-surf]').all()))
    tip = s.locator('[data-surf]').first.get_attribute('title') or ''
    check('Hover: the full reports — codes, each third, validity, NOTAM', 'RSC 06L 6/6/6 — dry' in tip and 'RSC 06R 6/6/6 — dry' in tip and 'First third: dry' in tip and 'Last third: dry' in tip and 'VALID' in tip and 'NOTAM S0920/26' in tip, tip)
    s2 = surf(page, 'CYYZ')
    t2 = ' '.join(s2.inner_text().split()) if s2.count() else ''
    check('No RSC: says so once for the runways (dry assumed, or what the METAR suggests)', t2.count('no RSC') == 1 and (('no RSC report (dry assumed)' in t2) or ('probably wet' in t2)), t2)
    ctx.close()

    # invented reports: wet and contaminated
    ctx, page = new_page(demo=False, notam=RSC)
    s = surf(page, 'CYUL')
    txt = ' '.join(s.inner_text().split()) if s.count() else ''
    check('Wet runway: "Wet 5/5/5"', '06L Wet 5/5/5' in txt, txt)
    check('Contaminated runway: worst first with depth — "Slush 1/8in / Dry snow 1/4in 3/5/3"', '06R Slush 1/8in / Dry snow 1/4in 3/5/3' in txt, txt)
    check('Colour class per surface: wet, contaminated', [x.get_attribute('data-surf') for x in s.locator('[data-surf]').all()] == ['wet', 'contam'])
    tip = s.locator('[data-surf]').nth(1).get_attribute('title') or ''
    check('Hover on the contaminated runway: each third and the remarks', 'First third: 30 % 1/8in dry snow' in tip and 'Second third: 50 % 1/8in slush' in tip and 'CHEMICALLY TREATED' in tip, tip)
    page.locator('#rw-CYUL').get_by_role('button', name='ATIS & details').click(); time.sleep(0.5)
    lst = page.locator('[data-rsc-list]')
    lt = ' '.join(lst.inner_text().split()) if lst.count() else ''
    check('Details: every RSC listed, wording the decoder does not know kept as published', '24L' in lt and 'GRAVEL WINDROWS' in lt, lt[:200])
    ctx.close()

    # French
    ctx, page = new_page(demo=False, lang='fr', notam=RSC)
    s = surf(page, 'CYUL')
    txt = ' '.join(s.inner_text().split()) if s.count() else ''
    check('French: Surface, Mouillée, Neige fondante, Neige sèche', 'Mouillée 5/5/5' in txt and 'Neige fondante 1/8in / Neige sèche 1/4in' in txt, txt)
    ctx.close()

    check('No page errors', not errs, errs[:3])
    b.close()

failed = [n for n, ok in res if not ok]
print(f'\n{len(res) - len(failed)}/{len(res)} passed')
sys.exit(1 if failed else 0)
