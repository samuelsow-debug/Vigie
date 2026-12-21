"""Airport weather → Discussion: period presets and typed times, another airport, the streamed answer and its
sources. /api/ocr?what=wxdisc is mocked (no Claude call). Usage: python3 e2e/wx_disc.py [base_url]"""
import json, math, os, re, subprocess, sys, time, urllib.parse
from datetime import datetime, timezone
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

now = datetime(2026, 12, 4, 17, 14, tzinfo=timezone.utc)
SOURCES = [{'k': 'metar', 'label': 'METAR 1700Z (NAV CANADA CFPS)', 'ok': True}, {'k': 'taf', 'label': 'TAF 1440Z (NAV CANADA CFPS)', 'ok': True},
           {'k': 'gfa', 'label': 'GFA GFACN33 1800Z, 0000Z', 'ok': True}, {'k': 'eccc', 'label': 'ECCC', 'ok': False, 'note': 'timeout'}]
BRIEF = 'IFR in snow from 2100Z, with visibility 1 to 2 miles and ceilings 700 feet; 4 to 6 centimetres by 0500Z. West winds 15 knots gusting 25 back easterly near 0000Z, runway change to the east likely. Snow showers near the southwest bedposts from 2200Z.'
TEXT = '## Briefing\n' + BRIEF + '\n## Summary\nMVFR in light snow until 2100Z (1600 EST), then IFR as a warm front lifts across the terminal; runway change to the east likely after 0000Z.\n## Discussion\nA warm front over Lake Erie lifts north this evening.\nWest winds back easterly near 0000Z.\n## Timeline\n- 1700Z–2059Z MVFR, ceilings 1500 ft.\n- 2100Z–0459Z IFR in snow.\n## Confidence\nModerate: frontal timing could slip by 2 h.'

# the CYYZ bedposts of the app (public list in shared/arrivalFixes.ts); their positions here are invented
_names = json.loads(subprocess.run(['npx', 'tsx', '--eval', "import('./shared/arrivalFixes.ts').then(m => console.log(JSON.stringify([...new Set(m.NOC_BEDPOSTS.CYYZ.map(b => b.fix ?? b.name))])))"],
                                   cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))), capture_output=True, text=True, check=True).stdout)
BP_POS = {n: {'lat': 43.68 + 0.5 * math.cos(i * 1.3), 'lon': -79.63 + 0.7 * math.sin(i * 1.3)} for i, n in enumerate(_names)}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errs = []
    def new_page(lang='en', status=200, width=1440):
        ctx = b.new_context(viewport={'width': width, 'height': 1100})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.clock.set_fixed_time(now)
        sent = []
        def handle(route):
            sent.append(json.loads(route.request.post_data or '{}'))
            if status != 200:
                route.fulfill(status=status, content_type='application/json', body=json.dumps({'configured': False, 'error': 'The AI text is not set up: ANTHROPIC_API_KEY is not configured on the server.'}))
            else:
                route.fulfill(status=200, content_type='text/plain; charset=utf-8', body=TEXT, headers={'x-vigie-model': 'claude-opus-5-5', 'x-vigie-at': '2026-12-04T17:14:30Z', 'x-vigie-cached': '0', 'x-vigie-sources': urllib.parse.quote(json.dumps(SOURCES), safe='')})
        page.route('**/api/ocr?what=wxdisc', handle)
        # bedpost positions (served by Vigie behind the passcode): invented ones, around the airport
        page.route('**/api/tiers?what=bedposts', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'configured': True, 'positions': BP_POS})))
        page.add_init_script("window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied.push(t); return Promise.resolve(); } } });")
        st = {'state': {'prefs': {'lang': lang, 'view': 'wx', 'demo': True, 'selected': 'CYYZ', 'timeMode': 'utc', 'wxTab': 'disc'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
        return ctx, page, sent

    ctx, page, sent = new_page()
    wd = page.locator('[data-wd]')
    check('A third tab "Discussion" in the airport weather detail', page.get_by_role('tab', name='Discussion', exact=True).get_attribute('aria-selected') == 'true' and wd.count() == 1)
    check('Selected airport by default (CYYZ)', page.locator('[data-wd-icao]').inner_text() == 'CYYZ')
    fr, to = page.locator('[data-tf=wd-from] input'), page.locator('[data-tf=wd-to] input')
    check('Default period: next 12 h from the current hour, typed fields filled (1700–0459)', page.get_by_role('radio', name='Next 12 h').get_attribute('aria-checked') == 'true' and fr.input_value() == '1700' and to.input_value() == '0459', (fr.input_value(), to.input_value()))
    check('Nothing is asked before the button (no automatic call); the demo note says it uses live data', not sent and 'live data' in wd.inner_text())
    check('The title says terminal weather', 'terminal weather discussion cyyz' in wd.locator('h4').first.inner_text().lower())
    page.locator('[data-wd-go]').click(); page.locator('[data-wd-foot]').wait_for(timeout=8000)
    s0 = sent[0] if sent else {}
    check('The request carries the airport, period, language, zone and the runways/ATIS known here', s0.get('icao') == 'CYYZ' and s0.get('from') == '2026-12-04T17:00:00.000Z' and s0.get('to') == '2026-12-05T05:00:00.000Z' and s0.get('lang') == 'en' and s0.get('tz') == 'America/Toronto' and len(s0.get('context', {}).get('runways', [])) >= 6 and 'atis' in s0.get('context', {}) and s0.get('context', {}).get('limits', {}).get('tail') == 5, {k: s0.get(k) for k in ('icao', 'from', 'to', 'tz')})
    txt = page.locator('.wd .cc-brief-text').inner_text()
    check('The discussion is shown with its sections and bullets', page.locator('.wd .cc-brief-text h4').count() == 4 and page.locator('.wd .cc-brief-text li').count() == 2 and 'warm front' in txt)
    br = page.locator('[data-wd-brief]')
    brp = br.locator('p')
    check('The briefing is shown apart, above the discussion, under "For the ops briefing"', br.count() == 1 and brp.count() == 1 and brp.inner_text() == BRIEF and 'FOR THE OPS BRIEFING' in br.inner_text().upper()
          and page.evaluate("() => { const a = document.querySelector('[data-wd-brief]'), b = document.querySelector('.wd .cc-brief'); return a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top; }"), br.inner_text()[:80].replace('\n', ' / '))
    check('…in bold, and not repeated in the discussion', int(page.evaluate("() => getComputedStyle(document.querySelector('[data-wd-brief] p')).fontWeight")) >= 700 and 'centimetres' not in txt and 'briefing' not in txt.lower())
    br.locator('[data-wd-brief-copy]').click(); time.sleep(.3)
    cp = page.evaluate('window.__copied')
    check('Its own Copy button copies the briefing alone, with the airport and the period', cp and cp[-1].startswith('CYYZ — 1700Z–0459Z\nAI-GENERATED (') and '\n\n' + BRIEF + '\n\nSources: ' in cp[-1], cp[-1:] if cp else cp)
    page.locator('[data-wd-copy]').click(); time.sleep(.3)
    cp = page.evaluate('window.__copied')
    check('…while the other Copy button keeps the whole discussion, briefing first', cp and cp[-1].startswith('CYYZ — 1700Z–0459Z\nAI-GENERATED (') and '\n\nBriefing\n' + BRIEF + '\nSummary\n' in cp[-1], cp[-1][:120] if cp else cp)
    bps = s0.get('context', {}).get('bedposts') or []
    check('The request carries the CYYZ bedposts with their positions (for the weather near them)', len(bps) >= len(_names) and {b['point'] for b in bps} == set(_names) and all(isinstance(b['lat'], (int, float)) for b in bps), bps[:2])
    foot = page.locator('[data-wd-foot]').inner_text()
    check('Footer: AI-written with the time, no model or Claude name, and the sources (unavailable ones marked)', 'AI-written at' in foot and 'claude' not in foot.lower() and 'GFA GFACN33 1800Z, 0000Z' in foot and 'ECCC ✗' in foot, foot)
    check('Title names the airport and the period', 'terminal weather discussion cyyz — 1700z–0459z' in wd.locator('h4').first.inner_text().lower(), wd.locator('h4').first.inner_text())
    page.get_by_role('radio', name='Next 6 h').click(); time.sleep(.3)
    check('Another period: the discussion for it is not written yet (button back to "Write")', page.locator('.wd .cc-brief-text').count() == 0 and 'Write the discussion' in page.locator('[data-wd-go]').inner_text() and to.input_value() == '2259')
    fr.fill('2000'); fr.press('Enter'); time.sleep(.2)
    to.fill('0200'); to.press('Enter'); time.sleep(.3)
    check('Typed times make a custom period; an end earlier than the start goes to the next day (2000Z–0159Z)', page.get_by_role('radio', name='Custom').get_attribute('aria-checked') == 'true' and '2000Z–0159Z' in wd.inner_text(), wd.locator('h4').first.inner_text())
    page.locator('[data-wd-go]').click(); page.locator('[data-wd-foot]').wait_for(timeout=8000)
    check('…and goes to the server', sent[-1]['from'] == '2026-12-04T20:00:00.000Z' and sent[-1]['to'] == '2026-12-05T02:00:00.000Z', (sent[-1]['from'], sent[-1]['to']))
    page.get_by_role('radio', name='Next 12 h').click(); time.sleep(.3)
    check('Back to an earlier period: its discussion is kept for the session', page.locator('.wd .cc-brief-text').count() == 1)
    oth = page.get_by_label('Another airport (ICAO code)')
    oth.fill('cyow'); oth.press('Enter'); time.sleep(.4)
    check('Any other airport by its ICAO code', page.locator('[data-wd-icao]').inner_text() == 'CYOW' and page.get_by_role('button', name='Back to CYYZ').count() == 1)
    page.locator('[data-wd-go]').click(); page.locator('[data-wd-foot]').wait_for(timeout=8000)
    check('…its discussion asks for that airport, with its position and the wind limits', sent[-1]['icao'] == 'CYOW' and isinstance(sent[-1]['context'].get('lat'), (int, float)) and sent[-1]['context'].get('limits', {}).get('dry') == 25, sent[-1]['context'].get('limits'))
    page.get_by_role('button', name='Back to CYYZ').click(); time.sleep(.3)
    check('"Back to" returns to the selected airport', page.locator('[data-wd-icao]').inner_text() == 'CYYZ')
    page.locator('[data-wd]').screenshot(path='/tmp/wd.png')
    ctx.close()

    ctx, page, sent = new_page(lang='fr', status=501)
    page.locator('[data-wd-go]').wait_for(state='visible')
    check('French labels', page.get_by_role('tab', name='Discussion', exact=True).count() == 1 and 'Rédiger la discussion' in page.locator('[data-wd-go]').inner_text() and page.get_by_role('radio', name='12 prochaines h').count() == 1)
    page.locator('[data-wd-go]').click(); time.sleep(.8)
    check('Missing AI provider is named', re.search(r'(OpenAI|Claude) n’est pas configuré',  page.locator('[data-wd] [role=alert]').inner_text()))
    ctx.close()

    ctx, page, sent = new_page(width=390)
    page.locator('.wxcard', has_text='CYYZ').first.click(); time.sleep(.5)
    page.locator('[data-wd]').screenshot(path='/tmp/wd_m.png')
    check('Phone width: the Discussion tab fits (nothing overflows)', page.locator('[data-wd]').is_visible() and page.evaluate('document.documentElement.scrollWidth') <= 390, page.evaluate('document.documentElement.scrollWidth'))
    ctx.close()

    check('No page errors', not errs, errs)
    b.close()

print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
