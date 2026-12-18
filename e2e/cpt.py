"""Run on a locally served production build with simulated feeds. No outbound requests."""
from playwright.sync_api import expect, sync_playwright
from urllib.parse import urlsplit
import os
import json
import sys

base = sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
sample = """icao,date,plan,mode,fromZ,untilZ,aar,dep,arrRwy,depRwy,wind,mrs,intervalSec,dpd,primary,secondary
CYYZ,2026-12-18,Alpha,Single,1100,1200,36,42,05,06L,,,,,,
CYYZ,2026-12-18,Bravo,Dual,1300,1430,42,42,05/06L,05,,,,,,
CYYZ,2026-12-18,Charlie,Trial,1430,1900,42,28,05/06L,05,,,,,,"""


def test(b,w,h,fr):
    page=b.new_page(viewport={'width':w,'height':h},is_mobile=w<1200,has_touch=w<1200)
    page.set_default_timeout(4200)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.clock.set_fixed_time('2026-12-18T12:03:00Z')
    page.route('**/*', lambda r: r.continue_() if urlsplit(r.request.url).netloc == urlsplit(base).netloc
               and not urlsplit(r.request.url).path.startswith('/api/') else r.abort())
    state=json.dumps(dict(version=2,state=dict(prefs=dict(demo=True,lang='fr' if fr else 'en',theme='dark' if fr else 'light',
        airports=['CYUL','CYYZ','CYYC','CYVR'],selected='CYUL',view='ops',refreshSec=0))))
    page.add_init_script(f"if(!localStorage.getItem('vigie.v1'))localStorage.setItem('vigie.v1',{json.dumps(state)})")
    page.goto(base+'/?view=demand&cpt=CYYZ')
    loc=page.locator
    button=lambda name:page.get_by_role('button',name=name,exact=True)
    click=lambda n: n.tap() if w<1200 else n.click()
    expect(loc('.cpt')).to_be_visible()
    expect(loc('.cp-airports button[aria-pressed="true"]')).to_contain_text('CYYZ')
    click(button('Importer ou coller' if fr else 'Import or paste'))
    if w==1440 or w==390:
        loc('.cp-import textarea').fill(sample.replace('Charlie',' '*36000+'Charlie'))
        click(button('Charger pour vérification' if fr else 'Load for review'))
    else:
        loc('.cp-import input').set_input_files(dict(name='big.csv',mimeType='text/csv',buffer=b'x'*(1024**2+1)))
        expect(loc('.cpt [role="alert"]')).to_contain_text('1 Mo' if fr else '1 MB')
        loc('.cp-import input').set_input_files(dict(name='test.csv',mimeType='text/csv',buffer=sample.replace('Charlie',' '*36000+'Charlie').encode()))
    expect(loc('.cp-row')).to_have_count(3)
    expect(loc('.cp-strip .gap')).to_contain_text('1200–1300Z')
    expect(loc('.cp-change')).to_contain_text('42 → 28')
    expect(loc('.cp-scroll tbody tr').nth(2).locator('td').nth(2)).not_to_have_text('—')
    assert loc('.cp-scroll tbody tr').nth(1).locator('td').nth(3).inner_text()=='—'
    if os.environ.get("SHOTS"):
        page.screenshot(path=f'../Cpt{w}entry.png')
    click(button('Marquer comme vérifié' if fr else 'Mark as reviewed'))
    expect(loc('.cp-reviewed')).to_be_visible()
    assert loc('.cpt').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    assert loc('html').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    if os.environ.get("SHOTS"):
        page.screenshot(path=f'../Cpt{w}.png')
    click(loc('.cp-airports button',has_text='CYVR'))
    expect(loc('.cp-row')).to_have_count(0)
    click(loc('.cp-airports button',has_text='CYYZ'))
    click(button('Notes du briefing' if fr else 'Briefing notes'))
    notes=loc('.call-text')
    box=loc('.cp-checks input')
    expect(box).not_to_be_checked()
    assert 'CPT QA' not in notes.input_value()
    click(box)
    assert 'CYYZ · CPT QA' in notes.input_value()
    assert '1200–1300Z' in notes.input_value() and 'Alpha' not in notes.input_value()
    click(loc('.call-brief .seg button').nth(1))
    assert 'CPT QA' not in notes.input_value()
    click(loc('.call-brief .seg button').first)
    click(loc('.call-scopes button').nth(1))
    expect(box).not_to_be_checked()
    click(box)
    assert 'Charlie' in notes.input_value() and 'Bravo' not in notes.input_value()
    assert 'Charlie' not in page.evaluate("localStorage.getItem('vigie.v1')")
    assert not errors, errors
    print('PASS',w,fr,'CPT import, gaps, review and optional notes')
    page.close()


with sync_playwright() as pw:
    b=pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv("AS_WEBKIT") else pw.chromium.launch(
        executable_path=os.getenv("CHROME_BIN"),args=['--no-sandbox'])
    for args in [(1440,900,False),(820,1180,True),(390,844,False)]:
        test(b,*args)
    b.close()
