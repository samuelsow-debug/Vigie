"""Map checks for layer opacity and oceanic tracks.
/api/tracks is answered with the server's own parser applied to the live FAA NMS NAT message of 2026-11-30
(tests/fixtures/nat-feed.ts); the browser clock is fixed at 2026-11-30 04:40Z so the Gander set is in force
and the Shanwick set is next. Usage: python3 e2e/map_tracks.py [base_url]"""
import json, subprocess, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

TRACKS = subprocess.run(['npx', 'tsx', '-e', """
import { NAT_FEED } from './tests/fixtures/nat-feed';
import { parseNmsNat } from './shared/tracks';
console.log(JSON.stringify({ generatedAt: '2026-11-30T04:39:00Z', fetchedAt: '2026-11-30T04:38:00.000Z', stale: false, source: 'FAA NMS (test)', nat: parseNmsNat(NAT_FEED, new Date('2026-11-30T04:38:00Z')), pacots: { available: false } }));
"""], capture_output=True, text=True, check=True).stdout
PACOTS = """(TDM TRK A 261130060001
2611300000 2611302300
LVLS 300 310 320 330 340 350
KALNA 40N160E 42N170E 43N180E 42N170W KATCH 39N160W 36N150W DANNO
RTS/RJAA OTR5 KALNA
RMK/0)"""

def opacities(page):
    return page.evaluate("[...document.querySelectorAll('.leaflet-tile-pane .leaflet-layer')].map(e => e.style.opacity)")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []

    def new_page(prefs, lang='en'):
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time('2026-11-30T04:40:00Z')
        page.route('**/api/wms-times**', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'layers': []})))
        st = {'state': {'prefs': {'lang': lang, 'view': 'map', 'timeMode': 'utc', **prefs}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        return ctx, page

    # ---------------------------------------------------------------- opacity (demo data)
    ctx, page = new_page({'demo': True})
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
    radar = page.locator('.lyrrow', has=page.locator('text=Radar — observed (ECCC')).first
    check('An opacity slider sits under each weather layer that is on', radar.locator('.opac input[type=range]').count() == 1 and page.locator('.opac').count() >= 1)
    check('Radar starts at its default opacity (72%)', '0.72' in opacities(page), opacities(page))
    sl = radar.locator('.opac input[type=range]')
    sl.fill('40'); time.sleep(.3)
    check('Moving the slider changes the radar layer opacity at once', '0.4' in opacities(page) and '0.72' not in opacities(page), opacities(page))
    check('The value is shown as a percentage', radar.locator('.opac output').inner_text().strip() == '40%')
    page.locator('.lyr', has=page.locator('text=Sea-level pressure')).locator('input').check(); time.sleep(.4)
    check('Each layer has its own setting (pressure keeps 90%)', '0.9' in opacities(page) and '0.4' in opacities(page), opacities(page))
    page.reload(wait_until='networkidle'); time.sleep(1)
    check('Opacity is kept after a reload', '0.4' in opacities(page), opacities(page))
    page.get_by_role('button', name='Reset weather opacity').click(); time.sleep(.3)
    check('"Reset weather opacity" restores the defaults', '0.72' in opacities(page) and '0.4' not in opacities(page), opacities(page))
    page.locator('.lyr', has=page.locator('text=FAA IFR enroute high')).locator('input').check(); time.sleep(.3)
    check('Chart layers have an opacity slider too', page.locator('.lyrrow', has=page.locator('text=FAA IFR enroute high')).locator('.opac').count() == 1)
    # demo tracks are labelled
    page.locator('.lyr', has=page.locator('text=North Atlantic tracks')).locator('input').check(); time.sleep(.6)
    check('With demonstration data on, tracks are labelled as invented', 'invented' in page.locator('.trkpanel').inner_text() and 'DEMO' in page.locator('.trkpanel').inner_text())
    ctx.close()

    # ---------------------------------------------------------------- NAT tracks (live parser output)
    ctx, page = new_page({'demo': False})
    calls = []
    def tracks_route(r):
        calls.append(r.request.url)
        r.fulfill(status=200, content_type='application/json', body=TRACKS)
    page.route('**/api/tracks**', tracks_route)
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
    check('No track request while the layer is off', not calls)
    page.locator('.lyr', has=page.locator('text=North Atlantic tracks')).locator('input').check(); time.sleep(1)
    sets = page.locator('.trkset')
    check('Two sets listed: Gander (in force) and Shanwick (next)', sets.count() == 2 and 'CZQX Gander' in sets.nth(0).inner_text() and 'In force now' in sets.nth(0).inner_text() and 'EGGX Shanwick' in sets.nth(1).inner_text() and 'Next' in sets.nth(1).inner_text(), [s.inner_text()[:60] for s in sets.all()])
    check('Validity and TMI shown', '0100Z–0800Z' in sets.nth(0).inner_text() and 'TMI 334' in sets.nth(0).inner_text(), sets.nth(0).inner_text())
    chips = sets.nth(0).locator('.trkchip')
    check('Gander chips T–Z, PBCS tracks marked', [c.inner_text().strip() for c in chips.all()] == list('TUVWXYZ') and sets.nth(0).locator('.trkchip.pbcs').count() == 5)
    lines = page.locator('.leaflet-overlay-pane path.trk:not(.trk-gap)')
    check('12 tracks drawn (7 eastbound in force, 5 westbound next)', lines.count() == 12 and page.locator('path.trk-east.trk-active').count() == 7 and page.locator('path.trk-west.trk-upcoming').count() == 5, lines.count())
    check('Next-set tracks are dashed', page.locator('path.trk-upcoming').first.get_attribute('stroke-dasharray') == '9 6')
    check('Track letters at both ends', page.locator('.trk-id').count() == 24)
    page.get_by_role('radio', name='Westbound').click(); time.sleep(.4)
    check('Direction filter: westbound only', page.locator('.leaflet-overlay-pane path.trk').count() == 5 and page.locator('path.trk-east').count() == 0)
    page.get_by_role('radio', name='Both').click(); time.sleep(.4)
    chips.first.click(); time.sleep(1.2)
    pop = page.locator('.trk-pop')
    txt = pop.inner_text() if pop.count() else ''
    check('Clicking a track chip opens its details', 'NAT T' in txt and 'NICSO 48/50 50/40 52/30 53/20 MALOT GISTI' in txt and 'PBCS' in txt and 'N285B' in txt, txt[:200])
    check('Details say named fixes are not placed on the map', 'Named fixes at the ends' in txt and 'NICSO' in txt)
    page.screenshot(path='docs/screenshots/map-nat-tracks.png')
    # paste a Pacific message
    page.locator('.trkpaste summary').click()
    page.locator('.trkpaste textarea').fill(PACOTS)
    page.get_by_role('button', name='Draw').click(); time.sleep(.6)
    check('A pasted PACOTS message is listed and drawn', 'Pasted message' in page.locator('.trkpanel').inner_text() and page.locator('.leaflet-overlay-pane path.trk').count() > 12)
    check('A named fix between coordinates is drawn dotted, not guessed', page.locator('path.trk-gap').count() == 1)
    page.locator('.trkpaste textarea').fill('RWY 06L CLSD')
    page.get_by_role('button', name='Draw').click(); time.sleep(.3)
    check('Text without coordinates is refused with a reason', 'No track with two or more coordinates' in page.locator('.trkpaste').inner_text())
    page.reload(wait_until='networkidle'); time.sleep(1.2)
    check('Pasted messages are kept after a reload', 'Pasted message' in page.locator('.trkpanel').inner_text())
    page.locator('.trkset', has=page.locator('text=Pasted message')).get_by_role('button', name='Remove this pasted message').click(); time.sleep(.4)
    check('A pasted message can be removed', 'Pasted message' not in page.locator('.trkpanel').inner_text() and page.locator('.leaflet-overlay-pane path.trk').count() == 12)
    ctx.close()

    # ---------------------------------------------------------------- feed down, French
    ctx, page = new_page({'demo': False}, lang='fr')
    page.route('**/api/tracks**', lambda r: r.fulfill(status=502, content_type='application/json', body=json.dumps({'error': 'HTTP 503'})))
    st = {'state': {'prefs': {'lang': 'fr', 'view': 'map', 'timeMode': 'utc', 'demo': False}, 'layerPrefs': {'base': 'auto', 'on': {'nat': True}, 'opacity': {}, 'saved': [], 'kmlOn': {}, 'kmlGroup': 'fir', 'kmlFirOn': [], 'kmlFirNodes': {}}}, 'version': 2}
    page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
    page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
    t = page.locator('.trkpanel').inner_text()
    check('Feed failure is stated, in French', 'Flux des routes indisponible' in t and 'HTTP 503' in t, t[:160])
    check('PACOTS note explains the missing public feed', 'aucun flux public' in t)
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
