"""Check the production NOTAM bundle, Shift desk and original-notice link with synthetic data.
Run npm run build and serve dist before invoking this test from the project root.
"""
import json
import os
import subprocess
import sys
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
NOW = '2026-12-18T03:30:00Z'
# Use the real entry point. Replace only the upstream CFPS response.
BUNDLE = r"""
import { GET } from './api/notam.js';
import assert from 'node:assert/strict';
const OriginalDate = Date;
globalThis.Date = class extends OriginalDate {
  static now() { return OriginalDate.parse('2026-12-18T03:30:00Z') }
  constructor(...args) { super(...(args.length ? args : [Date.now()])) }
};
const request = new Request('https://test.invalid/api/notam?ids=CYUL,CYYZ');
process.env.VIGIE_PASSCODE = 'only-for-this-local-test';
assert.equal((await GET(request)).status, 401);
delete process.env.VIGIE_PASSCODE;
globalThis.fetch = async url => {
  const site = new URL(url).searchParams.get('site');
  const raw = site === 'CYYZ' ?
    '(X0001/26 NOTAMN\nQ) CZYZ/QMRLC/IV/NBO/A/000/999/4341N07938W005\nA) CYYZ B) 2612180600 C) 2612181100\nE) RWY 15R/33L CLSD AVBL AS TWY NORTH OF TWY F1.)' :
    '(X0002/26 NOTAMN\nQ) CZUL/QMULC/IV/BO/A/000/999/4528N07344W005\nA) CYUL B) 2612180500 C) 2612181100\nE) HOLDING BAY 06R CLSD)';
  return Response.json({data:[{type:'notam', text:JSON.stringify({raw})}]});
};
const feed = await (await GET(request)).json();
assert.equal(feed.notams.length, 2);
process.stdout.write(JSON.stringify(feed));
"""
notams = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', BUNDLE]))
feeds = {
    'notam': notams, 'health': {'auth': True, 'warnings': [], 'atis': {}},
    'wx': {'stations': {}, 'sources': []}, 'atis': {'stations': {}, 'sources': []},
    'demand': {'airports': {}}, 'outlook': {'wx': {}, 'city': {}},
}
advisories = {'health': 'ok', 'gaps': ['NOC'], 'notices': [], 'reports': [], 'checked': NOW, 'date': NOW[:10]}


def serve(route):
    u = urlsplit(route.request.url)
    if u.netloc != urlsplit(BASE).netloc:
        route.abort()
    elif u.path.startswith('/api/'):
        route.fulfill(json=advisories if 'what=advisories' in u.query else feeds.get(u.path.split('/')[-1], {}))
    else:
        route.continue_()


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN'), args=['--no-sandbox'])
    for lang, width, bay, coverage in [('en', 1440, 'HOLDING BAY 06R', 'NOC restrictions'),
                                       ('fr', 820, 'AIRE D’ATTENTE 06R', 'restrictions NOC')]:
        errors = []
        page = browser.new_page(viewport={'width': width, 'height': 1000}, has_touch=width < 1100)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.clock.set_fixed_time(NOW)
        page.route('**/*', serve)
        prefs = {'view': 'overview', 'lang': lang, 'airports': ['CYUL', 'CYYZ'], 'selected': 'CYUL', 'refreshSec': 0}
        saved = json.dumps({'version': 2, 'state': {'prefs': prefs}})
        page.add_init_script(f"localStorage.setItem('vigie.v1',{json.dumps(saved)})")
        page.goto(BASE + '/?view=shift')
        ahead = page.locator('.sd-time')
        expect(ahead).to_have_count(2)
        expect(ahead.first).to_contain_text(bay)
        expect(ahead.last).to_contain_text('RWY 15R/33L')
        expect(page.locator('.sd')).not_to_contain_text('TWY')
        expect(page.locator('.sd')).to_contain_text(coverage)
        page.locator('.sd-tabs').get_by_text('Briefing', exact=True).click()
        text = page.locator('.sd-brief').input_value()
        assert bay in text and 'RWY 15R/33L' in text and 'TWY' not in text, text
        page.locator('.sd-tabs').get_by_text('Priorités' if lang == 'fr' else 'Priorities', exact=True).click()
        if width < 1100:
            ahead.last.tap()
        else:
            ahead.last.click()
        expect(page.locator('.drawer')).to_contain_text('X0001/26')
        expect(page.locator('.drawer')).to_contain_text('AVBL AS TWY NORTH OF TWY F1')
        page.keyboard.press('Escape')
        expect(page.locator('.drawer')).to_have_count(0)
        expect(page.locator('#notams .tl-nrow')).to_have_count(1)
        expect(page.locator('#notams .tl-nrow')).to_contain_text('X0001/26')
        page.keyboard.press('1')
        expect(page.locator('.view-ops')).to_be_visible()
        expect(page.locator('#notams')).to_have_count(0)
        page.keyboard.press('9')
        expect(page.locator('#notams')).to_be_visible()
        page.keyboard.press('s')
        expect(ahead).to_have_count(2)
        assert not errors, errors
        print('PASS', lang, width, 'production API, priorities, briefing, one-tap source, selected timeline and shortcuts')
        page.close()
    browser.close()
