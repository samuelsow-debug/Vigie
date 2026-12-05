"""ACC sectors layer (1.41): NAV CANADA sectorization in 2D by FIR — pick any FIR, specialty or sector, level filter.
Invented data routed in place of /api/tiers?what=sectors (the real data is sealed). Usage: python3 e2e/map_sectors.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright
from layers_helper import layer_box

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

def sq(x, y, w): return [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]]
DATA = {'configured': True, 'title': 'TEST SECTORS', 'volume': 'VOLUME 99 | 1 JANUARY 2026', 'firs': [
    {'id': 'CZUL', 'doc': 'TEST DOC', 'outline': [sq(-76, 44, 4)], 'specialties': [
        {'name': 'TEST HIGH', 'area': [sq(-76, 46, 4)], 'sectors': [
            {'code': 'AA', 'name': 'ALPHA', 'effective': '1 JANUARY 2026', 'freq': ['132.1 Testville'], 'layers': [{'band': '29000-60000', 'lo': 29000, 'hi': 60000, 'polys': [sq(-76, 46, 2)]}]},
            {'code': 'BB', 'name': 'BRAVO', 'effective': None, 'freq': ['133.2'], 'layers': [{'band': '00000-28999', 'lo': 0, 'hi': 28999, 'polys': [sq(-74, 46, 2)]}]}]},
        {'name': 'TEST LOW', 'area': [sq(-76, 44, 4)], 'sectors': [
            {'code': 'CC', 'name': 'CHARLIE', 'effective': None, 'freq': [], 'layers': [{'band': '00000-12999', 'lo': 0, 'hi': 12999, 'polys': [sq(-76, 44, 2)]}, {'band': '13000-28999', 'lo': 13000, 'hi': 28999, 'polys': [sq(-76, 44.5, 1.5)]}]}]}]},
    {'id': 'CZYZ', 'doc': 'TEST DOC 2', 'outline': [sq(-82, 43, 5)], 'specialties': [
        {'name': 'TEST TERMINAL', 'area': [sq(-80, 43, 1)], 'sectors': [{'code': 'DD', 'name': 'DELTA', 'effective': None, 'freq': [], 'layers': [{'band': '00000-16000', 'lo': 0, 'hi': 16000, 'polys': [sq(-80, 43, 1)]}]}]}]},
]}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(lang='en', body=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 950})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        page.route('**/api/tiers?what=sectors', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(body if body is not None else DATA)))
        lp = {'base': 'light', 'view': {'lat': 46, 'lon': -76, 'zoom': 6}, 'on': {}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'panel': True}
        st = {'state': {'prefs': {'lang': lang, 'view': 'map', 'timeMode': 'utc'}, 'layerPrefs': lp}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1.2)
        return ctx, page
    labels = lambda page: sorted(x.inner_text() for x in page.locator('.sc-label').all())
    def painted(page):
        return page.evaluate("""(() => { let n = 0; for (const c of document.querySelectorAll('.leaflet-overlay-pane canvas')) {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 16) if (d[i] > 0) n++; } return n; })()""")

    ctx, page = new_page()
    box = layer_box(page, 'sectors')
    check('Charts group has "ACC sectors (NAV CANADA)"', box.count() == 1 and 'ACC sectors' in page.locator('[data-layer=sectors]').inner_text())
    box.check(); time.sleep(1)
    pn = page.locator('[data-sc-panel]')
    check('Panel: source, level filter, search and one row per FIR', pn.count() == 1 and 'VOLUME 99' in pn.inner_text() and page.locator('[data-sc-fir]').count() == 2, [x.get_attribute('data-sc-fir') for x in page.locator('[data-sc-fir]').all()])
    check('Nothing drawn until something is ticked', painted(page) == 0 and labels(page) == [])
    page.locator('[data-sc-id="CZUL"]').check(); time.sleep(.8)
    check('Tick a FIR → its outline drawn and labelled', painted(page) > 0 and 'CZUL' in labels(page), labels(page))
    page.locator('[data-sc-fir="CZUL"] .tn-x').first.click(); time.sleep(.2)
    check('Expanded FIR lists its specialties with colour and sector counts', page.locator('[data-sc-spec]').count() == 2 and '2' in page.locator('[data-sc-spec-secs="CZUL|TEST HIGH"]').inner_text())
    page.locator('[data-sc-id="CZUL|TEST HIGH"]').check(); time.sleep(.5)
    check('Tick a specialty → its outline and name', 'TEST HIGH' in labels(page), labels(page))
    page.locator('[data-sc-all-sec="CZUL"]').click(); time.sleep(.6)
    check('"All sectors" of a FIR → every sector drawn with its code', all(c in labels(page) for c in ['AA', 'BB', 'CC']), labels(page))
    page.locator('[data-sc-spec="CZUL|TEST LOW"] .tn-x').first.click(); time.sleep(.2)
    row = page.locator('[data-sc-id="CZUL|TEST LOW|CC CHARLIE"]').locator('xpath=..')
    check('Sector rows give their bands in plain levels: "SFC–12,999 ft · 13,000 ft–FL289"', 'SFC–12,999 ft · 13,000 ft–FL289' in ' '.join(row.inner_text().split()), ' '.join(row.inner_text().split()))
    # level filter
    page.locator('[data-sc-level-on]').check(); time.sleep(.2)
    page.locator('[data-sc-level]').fill('350'); time.sleep(.6)
    check('Level FL350: only the bands containing it (AA)', [l for l in labels(page) if len(l) == 2] == ['AA'], labels(page))
    page.locator('[data-sc-level]').fill('50'); time.sleep(.6)
    check('Level 5,000 ft: the low bands (BB, CC)', [l for l in labels(page) if len(l) == 2] == ['BB', 'CC'], labels(page))
    page.locator('[data-sc-level-on]').uncheck(); time.sleep(.4)
    # hover a sector
    page.mouse.move(400, 400); time.sleep(.2)
    pt = page.evaluate("""(() => { const m = document.querySelector('.mapbox'); const r = m.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()""")
    found = ''
    for fx in [0.2, 0.3, 0.4, 0.5, 0.6]:
        for fy in [0.2, 0.3, 0.4, 0.5, 0.6]:
            page.mouse.move(pt[0] + pt[2] * fx, pt[1] + pt[3] * fy); time.sleep(.12)
            t = page.locator('.sc-tip').filter(has_text='ALPHA')
            if t.count(): found = ' '.join(t.first.inner_text().split()); break
        if found: break
    check('Hover on a sector: FIR, specialty, code and name, band (exact figures), frequency, effective date', 'AA ALPHA' in found and 'FL290–FL600' in found and '29000-60000' in found and '132.1 Testville' in found and 'effective 1 JANUARY 2026' in found, found)
    # search
    page.locator('[data-sc-q]').fill('delta'); time.sleep(.3)
    tree = ' '.join(page.locator('.sc-tree').inner_text().split())
    check('Search "delta" → only CZYZ / TEST TERMINAL / DD DELTA', 'DD DELTA' in tree and 'ALPHA' not in tree and 'CZUL' not in tree, tree[:120])
    page.locator('[data-sc-q]').fill('132.1'); time.sleep(.3)
    tree = ' '.join(page.locator('.sc-tree').inner_text().split())
    check('Search by frequency "132.1" → AA ALPHA', 'AA ALPHA' in tree and 'BRAVO' not in tree, tree[:120])
    page.locator('[data-sc-q]').fill(''); time.sleep(.2)
    n = page.locator('[data-sc-clear]').count()
    # kept after reload
    page.reload(wait_until='networkidle'); time.sleep(1.5)
    check('Ticks kept after reload', all(c in labels(page) for c in ['CZUL', 'TEST HIGH', 'AA', 'BB', 'CC']), labels(page))
    layer_box(page, 'sectors'); time.sleep(.3)
    page.locator('[data-sc-clear]').click(); time.sleep(.5)
    check('Clear: nothing drawn', labels(page) == [] and painted(page) == 0)
    ctx.close()

    ctx, page = new_page(body={'configured': False})
    layer_box(page, 'sectors').check(); time.sleep(.8)
    st = page.locator('[data-sc-status]')
    check('Not set up on the server: says so', st.count() == 1 and 'not configured' in st.inner_text().lower() or 'not set up' in st.inner_text().lower(), st.inner_text() if st.count() else '')
    ctx.close()

    ctx, page = new_page(lang='fr')
    layer_box(page, 'sectors').check(); time.sleep(.8)
    t = page.locator('[data-layer=sectors]').inner_text()
    check('French: Secteurs ACC, Seulement les tranches contenant un niveau', 'Secteurs ACC' in t and 'Seulement les tranches' in t, t[:100])
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()

print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
