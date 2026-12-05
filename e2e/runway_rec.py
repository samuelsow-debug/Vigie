"""Recommended runway on the Airport weather page (1.40): wind against your limits, RSC / surface, closures.
Demo data (CYYZ: 130°M 6 kt, rain, ATIS 05 / 06R; CYUL: RSC 6/6/6).
Usage: python3 e2e/runway_rec.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')


with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(lang='en', notam=None, w=1440, tab='metar'):
        ctx = b.new_context(viewport={'width': w, 'height': 1100})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        if notam is not None:
            page.route('**/api/notam**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'generatedAt': '2026-12-05T15:00:00Z', 'notams': [], 'removed': {'expired': [], 'cancelled': [], 'replaced': []}, 'rsc': notam, 'perSite': {}, 'parseErrors': []})))
        st = {'state': {'prefs': {'lang': lang, 'view': 'wx', 'demo': True, 'selected': 'CYYZ', 'timeMode': 'utc', 'wxTab': tab}}, 'version': 2}
        page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.5)
        if w < 600:
            page.locator('.wxcard:has-text("CYYZ")').first.click(); time.sleep(.5)
        return ctx, page
    txt = lambda loc: ' '.join(loc.inner_text().split()) if loc.count() else ''

    ctx, page = new_page()
    rr = page.locator('[data-rr]')
    t = txt(rr)
    check('Airport weather detail: "Recommended runway" block with the wind it is based on', rr.count() == 1 and 'RECOMMENDED RUNWAY' in t.upper() and 'METAR' in t, t[:90])
    best = page.locator('[data-rr-best]').get_attribute('data-rr-best')
    ends = [x.get_attribute('data-rr-end') for x in page.locator('[data-rr-end]').all()]
    check('Recommends the direction with every usable parallel, shown equally: 05, 06L, 06R', best == '05/06L/06R' and ends == ['05', '06L', '06R'], ends)
    check('Light wind, runways in use within limits: kept — "no change needed for the wind"', 'no change needed' in t, t[:200])
    alt = page.locator('[data-rr-alt]')
    check('…and names the runway best aligned with the wind (15L)', alt.count() == 1 and alt.get_attribute('data-rr-alt') == '15L', txt(alt))
    check('Surface from the METAR rain when there is no RSC: "wet (METAR precipitation, no RSC)"', 'wet (METAR precipitation, no RSC)' in t)
    check('TAF line for the next 12 h', page.locator('[data-rr-taf]').count() == 1, txt(page.locator('[data-rr-taf]')))
    page.locator('[data-rr-all]').click(); time.sleep(.2)
    rows = page.locator('[data-rr-row]')
    ids = [r.get_attribute('data-rr-row') for r in rows.all()]
    st = {r.get_attribute('data-rr-row'): txt(r) for r in rows.all()}
    check('All runway ends ranked, with components (gusts incl.), surface, length and limit status', len(ids) == 10 and 'over' in st.get('33R', '') and 'within' in st.get('15L', ''), ids)
    chips = {c.get_attribute('data-rr-chip') for c in page.locator('[data-rr-chip]').all()}
    check('Each airport card carries a REC chip with all the recommended runways (CYYZ: 05 06L 06R)', page.locator('[data-rr-chip]').count() >= 4 and '05/06L/06R' in chips, sorted(chips))

    # CYUL demo: RSC 6/6/6 on its runways → dry from the RSC
    page.locator('.wxcard:has-text("CYUL")').first.click(); time.sleep(.5)
    t = txt(page.locator('[data-rr]'))
    check('Surface from the RSC where there is one (CYUL demo: dry 6/6/6)', 'dry 6/6/6' in t, t[:200])
    ctx.close()
    # (contaminated RSC, closures and ATIS matching are covered by tests/rwyRec.test.ts — the demo feed is built in)

    # TAF tab: the block follows the TAF cursor's wind
    ctx, page = new_page(tab='taf')
    h = txt(page.locator('.rr-h'))
    check('TAF tab: recommendation for the TAF time shown (caption "TAF hhmmZ")', h.startswith('RECOMMENDED RUNWAY TAF') or 'TAF ' in h, h)
    ctx.close()

    # French and phone
    ctx, page = new_page(lang='fr', w=390)
    t = txt(page.locator('[data-rr]'))
    check('French: Piste recommandée, dans vos limites, vent', 'PISTE RECOMMANDÉE' in t.upper() and ('vos limites' in t or 'prudence' in t), t[:120])
    ov = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    check('Phone 390 px: no horizontal overflow', ov <= 0, f'overflow={ov}')
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()

print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
