"""Exercise the CYUL restriction and a concurrent short restriction on a local build."""
import json, os, subprocess, sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base = sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
def node(*args):
    return json.loads(subprocess.check_output(['node','--import','tsx',*args]))
fx = node('e2e/feed_fixture.ts','CYUL')
fx['notam']['notams'] = node('--input-type=module','-e',r"""
import {parseNotam} from './shared/notam.ts';
const make = (id,end,text) => parseNotam(`(${id} NOTAMN
Q) CZUL/QFALT/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2611261433 C) ${end}
E) ${text})`, {queriedFor:'CYUL',source:'test'});
console.log(JSON.stringify([
 make('E7441/26','2702261000','AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN 213FT\nFR:\nAD NON AVBL POUR ACFT ENVERGURE PLUS GRANDE QUE 213FT'),
 make('X1234/26','2611270100','AD CLSD EXC MEDEVAC'),
 make('X1235/26','2611261500','AD NOT AVBL TO HEL')
]));
""")
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME_BIN','/usr/bin/chromium'),args=['--no-sandbox'])
    for lang,width in [('en',1024),('fr',820),('en',390)]:
        p=browser.new_page(viewport=dict(width=width,height=1180),has_touch=True,is_mobile=True)
        p.clock.set_fixed_time('2026-11-26T18:22:00Z')
        prefs=dict(view='ops',airports=['CYUL'],selected='CYUL',lang=lang,demo=False,refreshSec=0)
        p.add_init_script("localStorage.setItem('vigie.v1',"+json.dumps(json.dumps(dict(version=2,state=dict(prefs=prefs))))+")")
        def serve(route):
            u=urlsplit(route.request.url)
            if u.netloc!=urlsplit(base).netloc: route.abort()
            elif u.path.startswith('/api/'): route.fulfill(json=fx.get(u.path.split('/')[-1],dict(configured=False,layers=[])))
            else: route.continue_()
        p.route('**/*',serve)
        p.goto(base)
        banner=p.locator('.tag-info[data-restriction="E7441/26"]')
        expect(banner).to_contain_text('Wingspan limit · 213 ft' if lang=='en' else 'Envergure maximale · 213 pi',timeout=15000)
        expect(p.locator('.att-strip [data-restriction="E7441/26"]')).to_have_count(0)
        expect(p.locator('[data-restriction="X1235/26"]')).to_have_count(0)
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        banner.tap()
        expect(p.locator('pre.raw').filter(has_text='E7441/26').first).to_contain_text('GREATER THAN 213FT')
        p.keyboard.press('Escape')
        short=p.locator('.tag-warn[data-restriction="X1234/26"]')
        expect(short).to_contain_text('AD CLSD EXC MEDEVAC')
        short.tap()
        expect(p.locator('pre.raw').filter(has_text='X1234/26').first).to_contain_text('EXC MEDEVAC')
        print('PASS',lang,width)
        p.close()
    browser.close()
