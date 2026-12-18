"""Exercise the NOTAM diagram at the inspected time using labelled demo notices and invented geometry.

Usage: CHROME_BIN=/path/to/chromium python3 e2e/notam_diagram_time.py [base_url]
No external NOTAM or diagram provider is contacted. The clock is fixed at 02:54Z on 1 Dec 2026.
"""
import json
import math
import os
import sys
from datetime import datetime
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
NOW = '2026-12-01T02:54:00Z'
AIRPORTS = ['CYUL', 'CYYZ', 'CYYC']
DB = json.loads((Path(__file__).resolve().parents[1] / 'src/data/airports.json').read_text())['airports']
RESULTS = []
MULTIPART_TEXT = ('TWY BM1, TWY BM2 AND TWY B4,\n'
                  ' TWY MT BTN APN AND TWY BM2,\n'
                  ' TWY B BTN HOLDING BAY 06L AND TWY I ,\n'
                  ' TWY C BTN TWY MT AND 1035FT WEST TWY E CLSD.')


def check(name, value, detail=''):
    RESULTS.append((name, bool(value)))
    print(('PASS' if value else 'FAIL'), name, str(detail) if detail else '', flush=True)


def epoch(iso):
    return round(datetime.fromisoformat(iso.replace('Z', '+00:00')).timestamp() * 1000)


def geometry(icao, multipart=False):
    ap = next(a for a in DB if a['icao'] == icao)

    def line(*points):
        return [value for x, y in points for value in [
            round(ap['lon'] + x / (111320 * math.cos(math.radians(ap['lat']))), 6),
            round(ap['lat'] + y / 110540, 6),
        ]]

    runways = ['06L/24R', '06R/24L'] if icao == 'CYUL' else ['15L/33R'] if icao == 'CYYZ' else ['11/29']
    ways = [{'k': 'rwy', 'ref': ref, 'w': 60, 'c': line((-1500, 600 - i * 1200), (1500, 1400 - i * 1200))}
            for i, ref in enumerate(runways)]
    ways += [
        {'k': 'twy', 'ref': 'B', 'c': line((-1200, 200), (-400, 400), (400, 600), (1200, 800))},
        {'k': 'twy', 'ref': 'A', 'c': line((-400, -300), (-400, 400), (-400, 900))},
        {'k': 'twy', 'ref': 'C', 'c': line((400, -100), (400, 600), (400, 1200))},
    ]
    if multipart and icao == 'CYUL':
        # Include the boundary taxiways too: the renderer must leave I and E unmarked.
        ways += [{'k': 'twy', 'ref': ref, 'c': line((-1200, -900 + i * 200), (-700, -900 + i * 200))}
                 for i, ref in enumerate(['BM1', 'BM2', 'B4', 'MT', 'I', 'E'])]
    return {'v': 2, 'icao': icao, 'fetchedAt': '2026-11-30T00:00:00Z', 'source': 'invented test geometry', 'ways': ways}


def open_page(browser, width=1440, lang='en', time_mode='utc', show=False, multipart=False):
    context = browser.new_context(viewport={'width': width, 'height': 1000}, has_touch=True)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.clock.set_fixed_time(NOW)

    def snapshot(route):
        name = route.request.url.rsplit('/', 1)[1].split('?')[0]
        if name == 'index.json':
            route.fulfill(json={icao: '2026-11-30' for icao in AIRPORTS})
        elif name[:-5] in AIRPORTS:
            route.fulfill(json=geometry(name[:-5], multipart))
        else:
            route.fulfill(status=404, body='')

    page.route('**/adm2/*.json', snapshot)
    page.route('**/api/airspace?kind=aerodrome*', lambda route: route.fulfill(status=503, json={'error': 'test forbids external data'}))
    page.route('**/api/tiers?what=admfix*', lambda route: route.fulfill(json={'configured': False}))
    page.route('**/api/wms-times**', lambda route: route.fulfill(json={'layers': []}))
    if multipart:
        # The text reproduces a parser regression; its identity, validity, schedule and geometry are invented.
        notice = {
            'id': 'X9901/26', 'kind': 'N', 'fir': 'CZUL', 'qcode': 'MXLC', 'scope': 'A',
            'locations': ['CYUL'], 'queriedFor': 'CYUL', 'relation': 'AD', 'source': 'fixture',
            'start': '2026-12-01T05:00:00Z', 'end': '2026-12-02T07:00:00Z', 'endEst': False, 'perm': False,
            'schedule': 'DLY 0500-0700', 'scheduleParsed': True,
            'intervals': [{'start': f'2026-12-{day:02d}T05:00:00Z', 'end': f'2026-12-{day:02d}T07:00:00Z'} for day in [1, 2]],
            'text': MULTIPART_TEXT, 'textFr': None, 'raw': MULTIPART_TEXT, 'category': 'TWY',
            'subjects': [f'TWY {ref}' for ref in ['BM1', 'BM2', 'B4', 'MT', 'B', 'C']],
            'issued': NOW, 'lower': None, 'upper': None, 'errors': [],
        }
        source = [{'source': 'fixture', 'ok': True, 'fetchedAt': NOW}]
        feeds = {
            'health': {'auth': False, 'atis': {}, 'warnings': [], 'version': 'test'},
            'wx': {'stations': {}, 'sources': source},
            'atis': {'stations': {icao: {'bulletins': [], 'errors': {}, 'notes': {}} for icao in AIRPORTS}, 'sources': source},
            'notam': {'generatedAt': NOW, 'notams': [notice], 'removed': {'expired': [], 'cancelled': [], 'replaced': []},
                      'rsc': {}, 'perSite': {icao: {'ok': True, 'fetchedAt': NOW} for icao in AIRPORTS}, 'parseErrors': [], 'fixture': True},
            'outlook': {'wx': {}, 'city': {}, 'sources': source},
            'demand': {'airports': {}, 'coverage': []},
            'tiers': {'configured': False},
            'airspace': {'error': 'test forbids external data', 'ways': []},
        }
        page.route('**/api/**', lambda route: route.fulfill(json=feeds.get(route.request.url.split('/api/')[1].split('?')[0], {})))
    state = {'version': 2, 'state': {'prefs': {
        'demo': not multipart, 'lang': lang, 'theme': 'dark', 'view': 'notams', 'timeMode': time_mode,
        'homeTz': 'America/Toronto', 'airports': AIRPORTS, 'selected': 'CYUL',
        'notamDiagram': show, 'notamWindow': 'tt', 'refreshSec': 0,
    }}}
    page.add_init_script("if (!sessionStorage.getItem('diagram-test-seeded')) {"
                         f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(state))});"
                         "sessionStorage.setItem('diagram-test-seeded', '1'); }")
    page.goto(BASE)
    expect(page.locator('#notams .tl-nowtag')).to_be_attached(timeout=15000)
    if show:
        expect(page.locator('[data-adm-at="CYUL"] .adm-svg')).to_be_visible(timeout=15000)
    return context, page, errors


def seek(page, iso):
    value = epoch(iso)
    slider = page.locator('[data-nt-time-slider]')
    bounds = slider.evaluate('e => [Number(e.min), Number(e.max)]')
    assert bounds[0] <= value <= bounds[1], (iso, bounds)
    slider.evaluate("""(e, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, String(value));
        e.dispatchEvent(new Event('input', {bubbles: true}));
        e.dispatchEvent(new Event('change', {bubbles: true}));
    }""", value)
    expect(page.locator('[data-adm-at]')).to_have_attribute('data-adm-time', str(value))


def at(page):
    return int(page.locator('[data-adm-at]').get_attribute('data-adm-time'))


def closures(page):
    return set(page.locator('[data-adm-at] [data-adm-closure]').evaluate_all('es => es.map(e => e.dataset.admClosure)'))


def check_split(page, name):
    workspace = page.locator('.tl-workspace').bounding_box()
    chart = page.locator('.tl-chart-pane').bounding_box()
    diagram = page.locator('.tl-diagram').bounding_box()
    svg = page.locator('.tl-diagram .adm-svg').bounding_box()
    check(f'{name} timeline and diagram occupy equal halves',
          abs(chart['width'] - diagram['width']) < 1 and chart['width'] >= workspace['width'] * .48
          and chart['x'] + chart['width'] < diagram['x'])
    check(f'{name} diagram matches the full height of the timeline and slider',
          abs(diagram['y'] - workspace['y']) < 1 and abs(diagram['height'] - workspace['height']) < 1
          and abs(chart['y'] + chart['height'] - diagram['y'] - diagram['height']) < 1)
    check(f'{name} map expands inside the pane', svg['height'] > 360 and svg['width'] > diagram['width'] - 32, svg)


def screenshot(page, name):
    folder = os.getenv('VIGIE_TEST_SCREENSHOTS')
    if folder:
        Path(folder).mkdir(parents=True, exist_ok=True)
        page.locator('#notams').screenshot(path=str(Path(folder) / f'{name}.png'))


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.getenv('CHROME_BIN'), args=['--no-sandbox'])
    ctx, page, errors = open_page(browser)
    check('Diagram is optional and starts closed', page.locator('[data-nt-diagram]').count() == 0)
    check('Actual NOW column remains available', page.locator('.tl-now').count() == 1 and page.locator('.tl-nowtag').inner_text() == 'NOW')
    page.locator('[data-nt-diagram-toggle]').click()
    expect(page.locator('[data-adm-at="CYUL"] .adm-svg')).to_be_visible(timeout=15000)
    check_split(page, 'Desktop')
    check('Opening the diagram inspects real now', at(page) == epoch(NOW) and closures(page) == set())
    check('Selection is persisted', page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.notamDiagram") is True)
    font = page.locator('[data-adm-at] .adm-tlab text').first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)')
    sign_height = page.locator('[data-adm-at] .adm-tlab rect').first.evaluate('e => e.getBoundingClientRect().height')
    check('Taxiway signs have a smaller screen footprint', font <= 9 and sign_height <= 12.2, (font, sign_height))
    check('Runway labels stay larger', page.locator('[data-adm-at] .adm-rlab text').first.evaluate('e => parseFloat(getComputedStyle(e).fontSize)') == 12)

    seek(page, '2026-12-01T03:00:00Z')
    check('Taxiway turns closed at its exact start', closures(page) == {'twy B'})
    seek(page, '2026-12-01T05:00:00Z')
    check('Runway and taxiway can be closed together', closures(page) == {'twy B', 'rwy 06R/24L'})
    check('Future inspection does not project current ATIS runways', page.locator('[data-adm-at] .adm-rwy.inuse').count() == 0)
    width = page.locator('[data-adm-closure="twy B"]').evaluate('e => e.getBBox().width')
    check('Partial taxiway closure covers the A–C stretch only', abs(width - 800) < 5, width)
    check('Closure is evidenced by its NOTAM', 'E7499/26' in page.locator('[data-adm-at]').inner_text())
    check('Nearby-airport notices are excluded from this airport diagram', 'Q1201/26' not in page.locator('[data-adm-at]').inner_text())
    page.locator('[data-adm-at]').get_by_role('button', name='E7499/26', exact=True).click()
    expect(page.locator('.drawer')).to_contain_text('TWY B BTN TWY A AND TWY C CLSD.')
    page.keyboard.press('Escape')
    check('Source notice opens and closes without losing selected time', at(page) == epoch('2026-12-01T05:00:00Z'))
    seek(page, '2026-12-01T10:00:00Z')
    check('Taxiway closure ends exactly at its scheduled end', closures(page) == {'rwy 06R/24L'})
    seek(page, '2026-12-01T11:00:00Z')
    check('Runway closure ends exactly at its scheduled end', closures(page) == set())
    seek(page, '2026-12-02T05:00:00Z')
    check('Daily closure returns on the next scheduled day', closures(page) == {'twy B', 'rwy 06R/24L'})
    page.locator('.tl-select').select_option('7d')
    seek(page, '2026-12-03T06:00:00Z')
    check('A day omitted from the runway schedule stays open', closures(page) == {'twy B'})
    seek(page, '2026-12-04T05:00:00Z')
    check('Later runway period starts after taxiway validity has ended', closures(page) == {'rwy 06R/24L'})
    seek(page, '2026-12-04T11:00:00Z')
    check('After the final period neither closure is shown', closures(page) == set())

    page.locator('.tl-select').select_option('6h')
    seek(page, '2026-12-01T06:00:00Z')
    real_now_left = page.locator('.tl-now').evaluate('e => e.style.left')
    slider = page.locator('[data-nt-time-slider]')
    slider.focus()
    page.keyboard.press('ArrowRight')
    check('Native slider can be operated from the keyboard', at(page) > epoch('2026-12-01T06:00:00Z'))
    check('Moving selected time does not move actual NOW', page.locator('.tl-now').evaluate('e => e.style.left') == real_now_left)
    seek(page, '2026-12-01T06:00:00Z')
    page.locator('[data-nt-time-handle]').scroll_into_view_if_needed()
    before = at(page)
    x0 = page.locator('[data-nt-time-handle]').bounding_box()['x']
    page.locator('.tl-scroll').evaluate("e => { const lw = parseFloat(getComputedStyle(e).getPropertyValue('--lw')); e.scrollLeft += ((e.clientWidth - lw) / 6) * 2; }")
    page.wait_for_timeout(350)
    check('Panning two hours moves the inspected instant by two hours', abs(at(page) - before - 7200000) < 120000, at(page) - before)
    check('Selected column stays anchored while timeline pans', abs(page.locator('[data-nt-time-handle]').bounding_box()['x'] - x0) < 3)
    handle = page.locator('[data-nt-time-handle]')
    hb = handle.bounding_box()
    track_width = page.locator('.tl-scroll').evaluate("e => e.clientWidth - parseFloat(getComputedStyle(e).getPropertyValue('--lw'))")
    before = at(page)
    page.mouse.move(hb['x'] + hb['width'] / 2, hb['y'] + hb['height'] / 2)
    page.mouse.down()
    page.mouse.move(hb['x'] + hb['width'] / 2 + track_width / 6, hb['y'] + hb['height'] / 2, steps=12)
    page.mouse.up()
    check('Dragging the timeline handle updates the inspected time', abs(at(page) - before - 3600000) < 180000, at(page) - before)
    check('Dragged column and diagram carry the same instant', epoch(page.locator('[data-nt-selected-time]').get_attribute('data-nt-selected-time')) == at(page))

    page.locator('.tl-select').select_option('tt')
    seek(page, '2026-12-02T05:00:00Z')
    page.locator('.fchip.cat-RWY_CLOSURE').click()
    page.locator('.fchip.cat-TWY').click()
    check('Hidden timeline categories do not erase airport closures', closures(page) == {'twy B', 'rwy 06R/24L'})
    page.locator('[data-nt-diagram-airport]').select_option('CYYZ')
    expect(page.locator('[data-adm-at="CYYZ"] .adm-svg')).to_have_attribute('aria-label', 'CYYZ Airport diagram')
    check('Changing airports uses the new airport geometry and notices', closures(page) == {'rwy 15L/33R'} and page.locator('[data-adm-at="CYUL"]').count() == 0)
    check('Airport selection keeps the inspected instant', at(page) == epoch('2026-12-02T05:00:00Z'))
    page.locator('[data-nt-diagram-airport]').select_option('CYYC')
    expect(page.locator('[data-adm-at="CYYC"] .adm-svg')).to_be_visible()
    check('Conditional runway restriction is amber, not a full red closure', page.locator('[data-adm-at] .adm-x.restricted[data-adm-closure="rwy 11/29"]').count() == 1 and page.locator('[data-adm-at] .adm-x.now').count() == 0)
    page.locator('[data-nt-diagram-airport]').select_option('CYUL')
    screenshot(page, 'notam-diagram-desktop')
    page.locator('[data-nt-time-now]').click()
    expect(page.locator('[data-adm-at]')).to_have_attribute('data-adm-time', str(epoch(NOW)))
    check('Now resets to live closures and live cursor', closures(page) == set())
    page.locator('.tl-select').select_option('6h')
    page.locator('.tl-nav button[aria-label^="Earlier"]').click()
    check('Past-only viewport disables inspection instead of inventing history', page.locator('[data-nt-time-slider]').is_disabled() and at(page) == epoch(NOW))
    page.locator('[data-nt-time-now]').click()
    expect(page.locator('[data-nt-time-slider]')).to_be_enabled()
    page.locator('[data-nt-diagram-toggle]').click()
    check('Closing the diagram leaves the existing timeline available', page.locator('[data-nt-diagram]').count() == 0 and page.locator('.tl-now').count() == 1)
    check('Closing the diagram restores the full timeline width',
          abs(page.locator('.tl-scroll').bounding_box()['width'] - page.locator('.tl-workspace').bounding_box()['width']) < 1)
    page.reload()
    expect(page.locator('[data-nt-diagram-toggle]')).to_be_visible()
    check('Hidden diagram preference survives reload', page.locator('[data-nt-diagram]').count() == 0)
    check('No desktop JavaScript errors', not errors, errors)
    ctx.close()

    for width in [1024, 390]:
        ctx, page, errors = open_page(browser, width=width, lang='fr', time_mode='local', show=True)
        page.locator('#notams').scroll_into_view_if_needed()
        page.locator('.tl-select').select_option('7d')
        seek(page, '2026-12-02T05:00:00Z')
        check(f'{width}px French/local time uses the same UTC instant', closures(page) == {'twy B', 'rwy 06R/24L'} and '00:00' in page.locator('[data-nt-inspection-time]').inner_text())
        check(f'{width}px controls and diagram fit the viewport', page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
        if width == 1024:
            check_split(page, 'Tablet')
        else:
            diagram = page.locator('.tl-diagram').bounding_box()
            chart = page.locator('.tl-chart-pane').bounding_box()
            check('Phone stacks the full-width diagram above the timeline',
                  abs(diagram['width'] - chart['width']) < 1 and diagram['y'] + diagram['height'] <= chart['y'])
        missing = page.locator('#notams').inner_text()
        check(f'{width}px translated controls have no missing i18n keys', not any(key in missing for key in ['nt.diagram.', 'nt.inspect.', 'adm.at.']))
        slider = page.locator('[data-nt-time-slider]')
        slider.focus()
        page.keyboard.press('End')
        endpoint = page.evaluate("""() => {
            const sc = document.querySelector('.tl-scroll'), s = sc.getBoundingClientRect(),
                c = document.querySelector('[data-nt-selected-time]').getBoundingClientRect(),
                lw = parseFloat(getComputedStyle(sc).getPropertyValue('--lw'));
            return {left: c.left, right: c.right, trackLeft: s.left + lw, trackRight: s.right};
        }""")
        check(f'{width}px slider endpoint remains on the visible timeline', endpoint['left'] < endpoint['trackRight'] + 1 and endpoint['right'] > endpoint['trackLeft'], endpoint)
        page.locator('[data-nt-time-now]').click()
        expect(page.locator('[data-adm-at]')).to_have_attribute('data-adm-time', str(epoch(NOW)))
        slider = page.locator('[data-nt-time-slider]')
        slider.scroll_into_view_if_needed()
        sb = slider.bounding_box()
        page.touchscreen.tap(sb['x'] + sb['width'] * .35, sb['y'] + sb['height'] / 2)
        check(f'{width}px touch selects a different inspection time', at(page) > epoch(NOW))
        seek(page, '2026-12-02T05:00:00Z')
        screenshot(page, f'notam-diagram-{width}')
        check(f'{width}px has no JavaScript errors', not errors, errors)
        ctx.close()

    ctx, page, errors = open_page(browser, show=True, multipart=True)
    check('Multipart fixture is not shown as closed before its start', closures(page) == set())
    seek(page, '2026-12-01T05:00:00Z')
    check('Multipart text identifies exactly the six closed subjects', closures(page) == {f'twy {ref}' for ref in ['BM1', 'BM2', 'B4', 'MT', 'B', 'C']}, closures(page))
    check_split(page, 'Multiple simultaneous closures')
    full = set(page.locator('[data-adm-at] .adm-x.now:not(.unplaced)').evaluate_all('es => es.map(e => e.dataset.admClosure)'))
    check('Only the three whole taxiways get full closure markings', full == {'twy BM1', 'twy BM2', 'twy B4'}, full)
    partial = page.locator('[data-adm-at] .adm-x.unplaced')
    rendered = partial.evaluate_all("es => es.map(e => ({ref: e.dataset.admClosure, stroke: getComputedStyle(e).stroke, dash: getComputedStyle(e).strokeDasharray}))")
    check('Unsupported partial boundaries use dashed amber outlines', {e['ref'] for e in rendered} == {'twy MT', 'twy B', 'twy C'} and all(e['stroke'] == 'rgb(245, 158, 11)' and e['dash'] != 'none' for e in rendered), rendered)
    check('Unlocated partial markings retain the pavement underneath', page.locator('[data-adm-at] .adm-x-in').count() == 3)
    panel_text = page.locator('[data-adm-at]').inner_text()
    check('Partial list retains apron, holding-bay and distance qualifiers', all(part in panel_text for part in ['APN', 'HOLDING BAY 06L', '1035FT WEST TWY E']))
    check('Legend explains that partial closure extents are unresolved', 'partial closure not located' in page.locator('[data-adm-at] .adm-legend').inner_text())
    boundary_signs = page.locator('[data-adm-at] .adm-tlab[data-adm-twy="I"], [data-adm-at] .adm-tlab[data-adm-twy="E"]')
    check('Boundary taxiways I and E stay unmarked', boundary_signs.count() == 2 and boundary_signs.evaluate_all('es => es.every(e => !e.classList.contains("closed"))'))
    seek(page, '2026-12-01T07:00:00Z')
    check('Whole and unresolved partial closures end together at the scheduled boundary', closures(page) == set())
    check('Multipart fixture has no JavaScript errors', not errors, errors)
    ctx.close()
    browser.close()

failed = [name for name, passed in RESULTS if not passed]
print(f'\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed', flush=True)
if failed:
    raise SystemExit(1)
