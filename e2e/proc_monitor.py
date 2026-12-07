"""SID / STAR monitoring (1.45): bell alerts for SID/STAR NOTAMs that appear, change or disappear at the monitored
aerodromes, an alert a week before the chart cycle behind the drawn procedures ends, and the NOTAMs shown in the map
procedures panel. Demo NOTAMs (CYYZ A5177/26: STAR TESTO TWO not authorized for non-GNSS aircraft — invented) and
INVENTED chart data routed in place of /api/tiers?what=procedures. Usage: python3 e2e/proc_monitor.py [base_url]"""
import json, sys, time
from playwright.sync_api import sync_playwright
from layers_helper import layer_box, open_group

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

END = time.gmtime(time.time() + 3 * 86400)
SRC = f"TEST charts effective 0901Z 29 OCT 2026 to 0901Z {time.strftime('%d', END)} {time.strftime('%b', END).upper()} {time.strftime('%Y', END)}, invented"
PROCS = {'configured': True, 'airports': {'CYYZ': {
    'source': SRC, 'var': -10, 'computed': [],
    'wpts': {'TSTA': [43.9, -80.2], 'TSTB': [43.8, -79.9], 'TSTC': [43.7, -79.7]},
    'stars': [{'id': 'TS2', 'name': 'TESTO TWO', 'code': 'TSTA.TESTO2', 'chart': 'T', 'trans': [], 'routes': [{'rwys': ['05', '06L', '06R'], 'pts': ['TSTA', 'TSTB', 'TSTC']}], 'restr': {}},
              {'id': 'TS3', 'name': 'SAMPLE THREE', 'code': 'TSTB.SAMPL3', 'chart': 'T', 'trans': [], 'routes': [{'rwys': ['23', '24L', '24R'], 'pts': ['TSTB', 'TSTC']}], 'restr': {}}],
    'iaps': [],
}}}
OLD_SIG = '2026-11-01T00:00:00.000Z|2099-01-01T00:00:00.000Z|||STAR OLDIE ONE ARR NOT AUTH§STAR OLDIE ONE§restricted'

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def page_for(view='ops', lang='en', extra=None):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.route('**/api/tiers?what=procedures', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(PROCS)))
        pg.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        st = {'state': {'prefs': {'demo': True, 'lang': lang, 'view': view, 'timeMode': 'utc', 'selected': 'CYYZ'},
                        # last look at CYYZ: a STAR NOTAM since withdrawn, and not yet the new one
                        'procBaseline': {'CYYZ': {'A5100/26': OLD_SIG}}, **(extra or {})}, 'version': 2}
        pg.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        pg.goto(BASE + '/', wait_until='networkidle'); pg.wait_for_timeout(2000)
        return ctx, pg

    ctx, pg = page_for()
    cnt = pg.locator('.icon-btn.bell .count')
    check('Bell counts the changes (new STAR NOTAM, withdrawn one, chart cycle ending)', cnt.count() == 1 and int(cnt.inner_text()) >= 3, cnt.inner_text() if cnt.count() else 'none')
    pg.locator('.icon-btn.bell').click(); pg.wait_for_timeout(400)
    new = pg.locator('li.al-proc-new')
    tx = ' '.join(new.inner_text().split()) if new.count() else ''
    check('New SID/STAR NOTAM: CYYZ, STAR TESTO TWO, restricted, A5177/26', new.count() == 1 and all(x in tx for x in ['CYYZ', 'New SID/STAR NOTAM', 'STAR TESTO TWO', 'restricted', 'A5177/26']), tx)
    gone = pg.locator('li.al-proc-removed')
    tg = ' '.join(gone.inner_text().split()) if gone.count() else ''
    check('Withdrawn before its end: STAR OLDIE ONE, A5100/26', gone.count() == 1 and 'no longer published' in tg and 'STAR OLDIE ONE' in tg and 'A5100/26' in tg, tg)
    cyc = pg.locator('li.al-cycle-soon')
    tc = ' '.join(cyc.inner_text().split()) if cyc.count() else ''
    check('Chart cycle ending within a week: CYYZ, date, send the new pages', cyc.count() == 1 and 'CYYZ' in tc and time.strftime('%d', END) + ' ' + time.strftime('%b', END).upper() in tc and 'send the new pages' in tc, tc)
    check('No alert for airports seen for the first time', pg.locator('li.al-proc-new').count() == 1)
    new.locator('button.linkish').click(); pg.wait_for_timeout(500)
    dr = pg.locator('.drawer, [role="dialog"]')
    check('Open shows the NOTAM', dr.count() > 0 and 'A5177/26' in dr.first.inner_text() and 'TESTO TWO' in dr.first.inner_text())
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    pg.locator('.icon-btn.bell').click(); pg.wait_for_timeout(300)
    pg.locator('.drawer button:has-text("Acknowledge all")').click(); pg.wait_for_timeout(300)
    pg.keyboard.press('Escape')
    pg.reload(wait_until='networkidle'); pg.wait_for_timeout(2500)
    # (until 1.55 this failed whenever the minute changed between the two loads: the demonstration NOTAMs timed from
    # the clock came back as "changed". They are now timed from 0000Z — tests/fixtures.test.ts.)
    back = pg.evaluate("() => (JSON.parse(localStorage.getItem('vigie.v1')).state.alerts || []).map(a => a.id)")
    check('After acknowledging and a reload: nothing comes back (seen, cycle remembered)', pg.locator('.icon-btn.bell .count').count() == 0, back)
    ctx.close()

    # map procedures panel: the SID/STAR NOTAMs and a tag on the STAR named
    lp = {'base': 'aviation', 'on': {'procs': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}, 'view': {'lat': 43.68, 'lon': -79.63, 'zoom': 9}, 'proc': {'all': True}}
    ctx, pg = page_for('map', extra={'layerPrefs': lp})
    open_group(pg, 'ops'); pg.wait_for_timeout(300)
    box = pg.locator('[data-pr-notams="CYYZ"]')
    check('Map procedures panel: CYYZ SID/STAR NOTAMs listed', box.count() == 1 and 'A5177/26' in box.inner_text() and 'STAR TESTO TWO' in box.inner_text(), box.inner_text() if box.count() else '')
    tag = pg.locator('li[data-proc="star:CYYZ:TS2"] [data-proc-notam="A5177/26"]')
    check('…and on the STAR it names (TESTO TWO), not on the other', tag.count() == 1 and pg.locator('li[data-proc="star:CYYZ:TS3"] [data-proc-notam]').count() == 0)
    was = pg.locator('li[data-proc="star:CYYZ:TS2"] input[type=checkbox]').is_checked()
    tag.click(); pg.wait_for_timeout(400)
    check('The tag opens the NOTAM without ticking the STAR off', 'A5177/26' in pg.locator('.drawer, [role="dialog"]').first.inner_text() and pg.locator('li[data-proc="star:CYYZ:TS2"] input[type=checkbox]').is_checked() == was)
    ctx.close()

    # French
    ctx, pg = page_for(lang='fr')
    pg.locator('.icon-btn.bell').click(); pg.wait_for_timeout(400)
    fr = ' '.join(pg.locator('.drawer').inner_text().split())
    check('French: Nouveau NOTAM SID/STAR, restreint, nouveau cycle', 'Nouveau NOTAM SID/STAR' in fr and 'restreint' in fr and 'Nouveau cycle de cartes' in fr, fr[:200])
    pg.screenshot(path='/tmp/shots/proc_alerts_fr.png')
    ctx.close()
    check('No page errors', not errs, errs[:3])
    b.close()
print(f"{sum(1 for _, ok in res if ok)}/{len(res)} passed")
