"""Local Vite smoke test. Synthetic usage only, with all generation and external requests blocked."""
import json
import os
import sys
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base = sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
assert urlsplit(base).hostname in ('127.0.0.1','localhost','::1')
expect.set_options(timeout=10000)


def check(browser, width, fr):
    page = browser.new_page(viewport=dict(width=width, height=850), has_touch=width<1200, is_mobile=width<1200)
    page.set_default_timeout(10000)
    errors, requests, saves = [], [], []
    page.on('pageerror', lambda err: errors.append(str(err)))
    usage = dict(available=True, day='2026-12-18', month='2026-12', dailyUSD=2, monthlyUSD=10,
                 dayUsedUSD=.04, monthUsedUSD=1.82, dayCalls=2, monthCalls=16, maxDayCalls=12, maxMonthCalls=150,
                 maxDailyUSD=5, maxMonthlyUSD=25)
    checks = []
    data = dict(providers=dict(openai=dict(configured=not fr, model='gpt-6.3-astra'),
                               claude=dict(configured=True, model='claude-opus-5-5')), budget=usage)

    def route(r):
        req = r.request
        url = urlsplit(req.url)
        if url.netloc != urlsplit(base).netloc:
            return r.abort()
        if not url.path.startswith('/api/'):
            return r.continue_()
        if url.path == '/api/ocr':
            requests.append((req.method, url.query))
            if req.method == 'GET' and url.query == 'what=ai-status':
                return r.fulfill(json=data)
            if req.method == 'POST' and url.query == 'what=ai-check':
                key = req.headers['x-vigie-ai']
                assert not req.post_data
                checks.append(key)
                model = data['providers'][key]['model']
                if len(checks) == 2:
                    return r.fulfill(json=dict(model='wrong-model', access='verified'))
                return r.fulfill(json=dict(model=model, access='denied' if fr else 'verified'))
            if req.method == 'POST' and url.query == 'what=ai-limits':
                saves.append((req.headers.get('x-vigie-settings'), req.post_data_json))
                usage.update(req.post_data_json)
                return r.fulfill(json=data)
        return r.abort()

    page.route('**/*', route)
    prefs = dict(view='overview', demo=True, refreshSec=0, lang='fr' if fr else 'en', theme='dark' if fr else 'light')
    initial = json.dumps(dict(version=2, state=dict(prefs=prefs)))
    page.add_init_script(f"if (!localStorage.getItem('vigie.v1')) localStorage.setItem('vigie.v1', {json.dumps(initial)})")
    settings = page.locator('.ai-settings')
    openai = settings.get_by_role('radio', name='OpenAI')
    claude = settings.get_by_role('radio', name='Claude')

    def open_panel():
        expect(page.locator('.ov')).to_be_visible()
        button = page.locator('.side-foot button', has_text='Paramètres' if fr else 'Settings')
        if not button.is_visible() or not button.evaluate('e=>e.getBoundingClientRect().left>=0'):
            page.locator('[aria-controls=sidebar]').click()
        button.click()
        expect(settings).to_be_visible()
        expect(settings).to_contain_text('claude-opus-5-5')

    def no_overflow():
        assert settings.evaluate('el=>el.scrollWidth <= el.clientWidth + 1')
        assert page.locator('.drawer-b').evaluate('el=>el.scrollWidth <= el.clientWidth + 1')

    page.goto(base)
    open_panel()
    expect(openai).to_be_checked()
    expect(settings).to_contain_text('Non configuré' if fr else 'gpt-6.3-astra')
    expect(settings).to_contain_text('1,82' if fr else '1.82')
    no_overflow()
    before_switch = list(requests)  # React StrictMode may re-mount Settings in development.
    assert before_switch and set(before_switch) == {('GET','what=ai-status')}, before_switch
    check_access = settings.get_by_role('button', name='Vérifier l’accès au modèle' if fr else 'Check model access')
    if fr:
        expect(check_access).to_have_count(0)
        claude.check()
    expect(check_access).to_be_visible()
    assert requests == before_switch
    check_access.click()
    expect(settings).to_contain_text('modèle refusé' if fr else 'API recognizes this model')
    no_overflow()
    check_access.click()
    failure = 'Vérification du modèle impossible' if fr else 'Could not verify this model'
    expect(settings).to_contain_text(failure)
    assert checks == ['claude' if fr else 'openai'] * 2
    before_switch = list(requests)
    if fr:
        openai.check()
    claude.check()
    expect(claude).to_be_checked()
    expect(settings).not_to_contain_text(failure)
    assert requests == before_switch, requests
    page.reload()
    open_panel()
    expect(claude).to_be_checked()
    settings.get_by_role('button', name='Modifier les limites' if fr else 'Edit limits').click()
    daily, monthly = settings.locator('form input').all()
    apply = settings.locator('button[type=submit]')
    expect(apply).to_be_disabled()
    daily.fill('5.01')
    expect(apply).to_be_disabled()
    daily.fill('1,25' if fr else '1.25')
    monthly.fill('7')
    expect(apply).to_be_enabled()
    no_overflow()
    assert not saves
    apply.click()
    expect(settings.locator('.ai-success')).to_be_visible()
    assert saves == [('1',{'dailyUSD':1.25,'monthlyUSD':7})], saves
    expect(settings).to_contain_text('1,25' if fr else '1.25')
    usage['available'] = False
    page.reload()
    open_panel()
    expect(settings).to_contain_text('budget indisponible' if fr else 'Budget check unavailable')
    expect(settings.locator('.ai-budget')).to_have_count(0)
    openai.check()
    expect(openai).to_be_checked()
    assert [r for r in requests if r!=('GET','what=ai-status')] == [('POST','what=ai-check')]*2 + [('POST','what=ai-limits')], requests
    assert not errors, errors
    print('PASS', width, prefs['lang'], 'AI provider persistence, no generation, budget editing and unavailable guard')
    page.close()


with sync_playwright() as pw:
    engine = pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.environ.get('CHROME_BIN','/usr/bin/chromium'),args=['--no-sandbox'])
    for size, french in [(1440, False), (820, True), (390, False), (320, True)]:
        check(engine, size, french)
    engine.close()
