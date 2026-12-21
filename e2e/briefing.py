"""Serve dist on localhost and run this against offline demo feeds and a stubbed AI reply."""
import json
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8787'


def run(browser, width, height, fr=False):
    touch = width < 1200
    page = browser.new_page(viewport=dict(width=width, height=height), is_mobile=touch, has_touch=touch)
    errors, sent = [], []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.clock.set_fixed_time('2026-12-18T11:10:00Z')

    def route(r):
        if r.request.url == base + '/api/ocr?what=briefing':
            sent.append(r.request.post_data_json)
            r.fulfill(json=dict(answer='**Mock reply** ' + str(len(sent)), at=f'2026-12-18T11:11:0{len(sent)}Z'))
        elif urlsplit(r.request.url).netloc == urlsplit(base).netloc and '/api/' not in r.request.url:
            r.continue_()
        else:
            r.abort()

    page.route('**/*', route)
    prefs = dict(lang='fr' if fr else 'en', theme='dark' if fr else 'light', view='shift', demo=True,
                 airports=['CYUL','CYYZ','CYHZ','CYYT','CYVR','CYYC','CYEG','CYWG'], selected='CYUL', refreshSec=0)
    state = json.dumps(dict(state=dict(prefs=prefs), version=2))
    page.add_init_script(f"if (!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1',{json.dumps(state)})")
    page.set_default_timeout(5000)
    page.goto(base + '/?view=shift&brief=east')
    loc = page.locator
    click = lambda node: node.tap() if touch else node.click()
    notes = loc('.call-text')
    ai = loc('[data-questions=briefing]')
    ask = ai.locator('textarea')
    scope = loc('.call-scopes button')
    script = loc('.call-brief .seg button')
    expect(notes).to_be_visible()
    expect(scope.nth(0)).to_contain_text('0745 ET / 1245Z')
    expect(scope.nth(1)).to_contain_text('1045 ET / 1545Z')
    page.wait_for_function("document.querySelector('.call-text').value.includes('AADC ') && document.querySelector('.call-text').value.includes('ATIS Z ')")
    old = notes.input_value()
    assert 'CYVR' not in old and all(i in old for i in ['CYYZ','CYUL','CYHZ','CYYT']), old
    click(ask)
    expect(ai.locator('.aq-suggestions button')).to_have_count(3)
    if os.getenv('SHOTS'):
        page.screenshot(path=f'../brief{width}.png')
    click(ai.locator('.aq-suggestions button').first)
    assert not sent and ask.input_value()
    click(ai.locator('[data-ask-send]'))
    expect(ai.locator('article')).to_contain_text('Mock reply 1')
    assert notes.input_value() == old, (old, notes.input_value())
    assert 'CYVR' not in sent[0]['context']
    assert sent[0]['scope'] == 'east' and sent[0]['inquiry']['reference']['text'] == old
    click(ai.get_by_role('button', name='Ajouter au brouillon' if fr else 'Add to draft'))
    assert notes.input_value() == old + '\n\nMock reply 1'
    notes.fill('Personal edit for CYYZ')
    ask.fill('Follow up')
    ask.press('Enter')
    expect(ai.locator('article:visible')).to_contain_text('Mock reply 2')
    assert sent[1]['inquiry']['history'][0]['answer'] == '**Mock reply** 1'
    assert sent[1]['inquiry']['reference']['text'] == 'Personal edit for CYYZ'
    assert loc('.call-layout').evaluate('e=>e.scrollWidth <= e.clientWidth+1'), width
    click(scope.nth(1))
    expect(ai.locator('article')).to_have_count(0)
    assert notes.input_value().startswith('CYVR') and 'CYYT' in notes.input_value()
    click(script.nth(1))
    assert ('Bonjour' if fr else 'Good morning') in notes.input_value()
    ask.fill('National')
    click(ai.locator('[data-ask-send]'))
    expect(ai.locator('article')).to_contain_text('Mock reply 3')
    assert sent[2]['scope'] == 'national' and sent[2]['inquiry']['history'] == []
    assert 'Personal edit' not in json.dumps(sent[2])
    click(loc('.sd header button').filter(has_text='1245Z'))
    expect(loc('[data-planning-briefings]')).to_be_visible()
    click(loc('.sd-tabs button').filter(has_text='Briefing').last)
    expect(scope.first).to_have_attribute('aria-pressed', 'true')
    expect(ai.locator('article:visible')).to_contain_text('Mock reply 2')
    click(script.first)
    assert notes.input_value() == 'Personal edit for CYYZ'
    click(ai.locator('[data-ask-clear]'))
    expect(ai.locator('article')).to_have_count(0)
    page.reload()
    expect(notes).to_be_visible()
    assert 'Personal edit' not in notes.input_value()
    assert not errors, errors
    print('PASS', width, height, 'fr' if fr else 'en', 'scoped chat, suggestions, opt-in edits, scripts, privacy')
    page.close()


with sync_playwright() as pw:
    if os.getenv('AS_WEBKIT'):
        b = pw.webkit.launch(executable_path=pw.webkit.executable_path)
    else:
        b = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN'), args=['--no-sandbox'])
    for params in [(1440, 900), (820, 1180, True), (1180, 820), (390, 844)]:
        run(b, *params)
    b.close()
