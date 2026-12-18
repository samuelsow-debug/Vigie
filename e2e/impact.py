"""Offline impact board checks. CHROME_BIN=/path/to/chrome python3 e2e/impact.py [base_url]"""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8787').rstrip('/')
ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 18, 16, 55, tzinfo=timezone.utc)
HUBS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR']
errors = []


def feeds():
    # Parse synthetic raw bulletins and FAA quarter counts using the app's normal API formats.
    fixture = """
      const {mock}=require('node:test');
      const {demoFeed}=require('./src/fixtures.ts');
      const {parseTaf}=require('./shared/taf.ts');
      const {parseMetar}=require('./shared/metar.ts');
      const {parseAtis}=require('./shared/atis.ts');
      const {parseAadc}=require('./shared/aadc.ts');
      const now=new Date(process.argv[1]), ids=process.argv[2].split(',');
      mock.timers.enable({apis:['Date'],now});
      Promise.all(['wx','atis','notam','demand'].map(key=>demoFeed(key,{ids}))).then(([wx,atis,notam,demand])=>{
        const obs=parseMetar('METAR CYYZ 181645Z 26010KT 15SM SCT030 M01/M03 A2971',now);
        wx.stations.CYYZ.metar=obs;
        wx.stations.CYYZ.recent=[{raw:obs.raw,time:obs.time,source:'fixture'}];
        atis.stations.CYYZ.bulletins=[parseAtis('CYYZ ARR ATIS K\\n1645Z 26010KT 15SM SCT030\\nLDG RWY 24L AND 23 DEP RWY 23.',
          {station:'CYYZ',source:'fixture',retrievedAt:now.toISOString(),ref:now})];
        wx.stations.CYYZ.taf=parseTaf('TAF CYYZ 181640Z 1817/1917 26010KT P6SM SCT030 '+
          'FM181730 28016G28KT 2SM -SN OVC007 TEMPO 1818/1819 1/2SM SN VV003 '+
          'FM181930 29012KT P6SM SCT020',now);
        const arrivals=[16,12,8,8,8,8,10,11,...Array(16).fill(8)];
        const timeBuckets=arrivals.map((count,i)=>({
          time:String(17+Math.floor(i/4))+String(15*(i%4)).padStart(2,'0'), day:'18',
          counts:[{type:'STATUS',name:i<4?'Flight Active':'Departing',count}],flights:[]
        }));
        demand.source='faa-aadc';
        demand.airports.CYYZ.data=parseAadc({name:'CYYZ',year:2026,month:12,day:18,dateTime:'181655',
          totalFlightCount:arrivals.reduce((a,b)=>a+b), defaultAarRate:48,
          rates:Array(6).fill('48'),timeBuckets},now);
        const amended=parseTaf(wx.stations.CYYZ.taf.raw.replace('FM181730','FM181745'),now);
        process.stdout.write(JSON.stringify({wx,atis,notam,demand,amended}));
      });
    """
    result = subprocess.check_output(['node', '--import', 'tsx', '-e', fixture, NOW.isoformat(), ','.join(HUBS)], cwd=ROOT)
    data = json.loads(result)
    assert not data['wx']['stations']['CYYZ']['taf']['errors']
    data['health'] = dict(auth=True, version='3.0.1', atis={}, warnings=[])
    return data


def visit(browser, lang):
    tablet = lang == 'fr'
    page = browser.new_page(viewport=dict(width=820 if tablet else 1440, height=1180 if tablet else 960),
                            has_touch=tablet, locale=lang, service_workers='block')
    page.set_default_timeout(7500)
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.clock.set_fixed_time(NOW)
    data, sent = feeds(), []

    def serve(route):
        request = route.request
        url = urlsplit(request.url)
        if request.method != 'GET' or url.path == '/api/ocr':
            sent.append(request.url)
            return route.fulfill(status=403, json={'error': 'unexpected request'})
        if url.netloc != urlsplit(BASE).netloc:
            return route.abort()
        if not url.path.startswith('/api/'):
            return route.continue_()
        if 'what=advisories' in url.query:
            return route.fulfill(json=dict(date='2026-12-18', checked=NOW.isoformat(), health='ok',
                                           notices=[], reports=[], gaps=[]))
        return route.fulfill(json=data.get(url.path[5:], dict(configured=False, layers=[])))

    page.route('**/*', serve)
    prefs = dict(demo=False, view='shift', airports=HUBS, selected='CYUL', lang=lang, timeMode='utc',
                 theme='dark' if tablet else 'light', refreshSec=0, aarOverride={'CYYZ': 44})
    state = json.dumps(dict(state=dict(prefs=prefs), version=2))
    page.add_init_script(f"if(!localStorage.getItem('vigie.v1'))localStorage.setItem('vigie.v1',{json.dumps(state)})")
    page.goto(BASE + '/?view=shift&tab=impact')
    board = page.locator('.im-board')
    expect(board).to_be_visible()
    expect(board.locator('[data-im-site]')).to_have_count(4)
    for code in HUBS:
        expect(board.locator(f'button[data-im-site={code}]')).to_be_visible()
    site = board.locator('[data-im-site=CYYZ]')
    site.tap() if tablet else site.click()
    expect(board.locator('.im-status')).to_contain_text('ARR 23/24L · DEP 23')
    expect(board.locator('.im-wx')).to_contain_text('METAR 1645Z')
    expect(board.locator('.im-wx')).to_contain_text('OVC007')
    expect(board.locator('.im-wx')).to_contain_text('1730Z')
    expect(board.locator('.im-cond')).to_contain_text('TEMPO 1800Z–1900Z')
    expect(board.locator('.im-cond')).to_contain_text('VV003')
    expect(board.locator('.im-cond')).to_contain_text('conditionnel' if tablet else 'conditional')
    expect(board.locator('.im-brief')).to_be_visible()
    assert not sent, sent
    return page, board, data, sent


def fits(page):
    assert page.evaluate("""() => document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll('.im-board,.im-results,.im-brief,.im-changes')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)"""), page.viewport_size


def scenario(board):
    source = board.locator('select[data-im-source]')
    rate = board.locator('input[data-im-aar]')
    duration = board.locator('select[data-im-duration]')
    summary = board.locator('.im-results')
    expect(source).to_have_value('fsm')
    expect(rate).to_have_value('')
    expect(duration).to_have_value('4')
    expect(source.locator('option[value=cpt]')).to_have_attribute('disabled', '')
    expect(board.locator('.im-head h2')).to_have_text('CYYZ · 1700Z–1900Z')
    expect(board.locator('.im-head select').first.locator('option')).to_have_count(24)
    cells = board.locator('.im-grid [data-im-cell]')
    expect(cells).to_have_count(8)
    expect(cells.locator('time')).to_have_text(['1700', '1715', '1730', '1745', '1800', '1815', '1830', '1845'])
    expect(cells.locator('b')).to_have_text(['16', '12', '8', '8', '8', '8', '10', '11'])
    expect(board.locator('.im-windows button')).to_contain_text('1700Z–1715Z')
    expect(board.locator('.im-windows button')).to_contain_text('+4 / 15 min')
    metrics = summary.locator('strong')
    expect(metrics).to_have_text(['4 · 1715Z', '0', '1745Z'])
    source.select_option('manual')
    expect(board.locator('.im-plans')).to_contain_text('AAR44')
    expect(metrics).to_have_text(['6 · 1730Z', '0', '1800Z'])
    source.select_option('fsm')
    rate.fill('36')
    expect(metrics).to_have_text(['10 · 1730Z', '8', '1830Z'])
    expect(summary.locator('small:last-child')).to_have_text(['FSM · 4 · 1715Z', 'FSM · 0', 'FSM · 1745Z'])
    expect(cells.locator('span:first-of-type')).to_have_text(['9'] * 4 + ['12'] * 4)
    expect(cells.locator('span:last-of-type')).to_have_text(['7', '10', '9', '8', '4', '0', '0', '0'])
    cells.nth(2).click()
    expect(board.locator('.im-detail')).to_contain_text('1730Z–1745Z')
    expect(board.locator('.im-detail')).to_contain_text('FSM AAR48 · Simulation AAR36')
    expect(board.locator('.im-detail')).to_contain_text('OVC007')
    duration.select_option('2')
    expect(metrics).to_have_text(['10 · 1730Z', '2', '1815Z'])
    duration.select_option('4')
    expect(metrics).to_have_text(['10 · 1730Z', '8', '1830Z'])
    print('PASS 1700Z FSM 48 vs 36 for one hour, queue peaks 4/10, end 0/8, clears 1745Z/1830Z')


def history(page, board, data):
    changes = board.locator('.im-changes')
    airport = data['demand']['airports']['CYYZ']
    key = 'vigie.shift.impact.v1.live'
    mark = changes.locator('button[data-im-mark]')
    assert not page.evaluate('key=>localStorage.getItem(key)', key)
    mark.click()
    expect(changes).to_contain_text('1655Z')
    assert page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.aarOverride.CYYZ") == 44
    point = page.evaluate('key=>JSON.parse(localStorage.getItem(key))', key)
    assert point['call'] is None and 'Unsent local test draft' not in json.dumps(point)
    row = next(r for r in point['rows'] if r['id'] == 'CYYZ')
    first = next(s for s in row['slots'] if s['at'] == int(NOW.replace(hour=17, minute=0).timestamp()*1000))
    assert first['fsm'] == 48 and first['demand'] == 16
    assert set(first) == {'at', 'demand', 'fsm', 'main', 'conditional'}

    # A new issue should be compared with the local mark, not the trial rate or a running average.
    airport['data']['rates'][0]['aar'] = 44
    first = airport['data']['buckets'][0]
    first.update(total=19, raw={'Flight Active': 19})
    first['status']['active'] = 19
    data['wx']['stations']['CYYZ']['taf'] = data['amended']
    page.goto(BASE + '/?view=shift&tab=impact')
    board.locator('[data-im-site=CYYZ]').click()
    expect(changes).to_contain_text('Demand · 1700Z · 16 → 19')
    expect(changes).to_contain_text('AAR FSM · 1700Z · 48 → 44')
    expect(changes).to_contain_text('1730Z → 1745Z')
    assert page.evaluate('key=>JSON.parse(localStorage.getItem(key))', key) == point
    print('PASS Local baseline survives reload and compares demand, published AAR and TAF timing')

    def refresh():
        with page.expect_response(lambda r: '/api/demand?ids=' in r.url and 'fresh=1' in r.url):
            page.locator('.refresh button').click()

    # A missing quarter must break the carry even if every AAR is available.
    missing = airport['data']['buckets'].pop(2)
    refresh()
    expect(board.locator('.im-results')).to_contain_text(re.compile(r'Incomplete|Unavailable', re.I))
    cells = board.locator('.im-grid [data-im-cell]')
    expect(cells.nth(2).locator('b')).to_have_text('—')
    expect(cells.nth(3).locator('b')).to_have_text('8')
    expect(cells.locator('span:last-of-type')).to_have_text(['8', '9'] + ['—'] * 6)
    expect(changes).to_contain_text('Partial coverage')
    print('PASS Missing 1730Z quarter breaks queue and flags partial coverage')
    # A missing published AAR must not be backfilled from the generic default or saved override.
    airport['data']['buckets'].insert(2, missing)
    airport['data']['rates'][1]['aar'] = None
    refresh()
    expect(cells.locator('span:first-of-type')).to_have_text(['11'] * 4 + ['—'] * 4)
    expect(cells.nth(4).locator('b')).to_have_text('8')
    expect(board.locator('.im-results strong')).to_have_text(['—', '3', '—'])
    print('PASS Missing FSM rate stays unknown despite default and saved AAR')

    airport['data']['rates'][1]['aar'] = 48
    airport.update(stale=True, fetchedAt='2026-12-18T16:30:00Z')
    refresh()
    expect(board.locator('.im-status')).to_contain_text('Stale AADC')
    expect(cells.locator('b')).to_have_text(['—'] * 8)
    expect(cells.locator('span:first-of-type')).to_have_text(['—'] * 8)
    expect(changes).not_to_contain_text('16 → 19')
    expect(board.locator('.im-brief')).not_to_contain_text('19 arrivals')
    expect(board.locator('.im-wx')).to_contain_text('OVC007')
    print('PASS Stale AADC data cannot populate the grid or comparison')


def run(browser, lang):
    page, board, data, sent = visit(browser, lang)
    scenario(board)
    fits(page)
    if os.getenv('SHOTS'):
        folder = Path(os.environ['SHOTS'])
        folder.mkdir(parents=True, exist_ok=True)
        page.evaluate('window.scrollTo({top:0,behavior:"instant"})')
        page.screenshot(path=folder / f'impact-{lang}.png', full_page=True)
        board.locator('.im-brief').screenshot(path=folder / f'impact-brief-{lang}.png')
    brief = board.locator('.im-brief')
    expect(brief.get_by_role('heading', name='Call preparation' if lang == 'en' else 'Préparation de l’appel')).to_be_visible()
    for text in ('CYYZ', 'AAR36', 'AAR48', 'CMAC East' if lang == 'en' else 'CMAC Est', 'NTMU', 'ODM'):
        expect(brief).to_contain_text(text)
    question = brief.locator('[data-questions=briefing] textarea')
    question.fill('What changes at 1800Z?')
    expect(brief.locator('[data-ask-send]')).to_be_enabled()
    if lang == 'en':
        brief.get_by_role('button', name='Pin to briefing').click()
        unpin = brief.get_by_role('button', name='Unpin questions')
        expect(unpin).to_have_attribute('aria-pressed', 'true')
        unpin.click()
        brief.get_by_role('button', name='NOM log draft').click()
        draft = brief.locator('.im-brief-edit textarea')
        expect(draft).to_have_value(re.compile('CYYZ'))
        draft.fill('Unsent local test draft')
        board.locator('input[data-im-aar]').fill('40')
        expect(brief.locator('.im-brief-edit')).to_contain_text('scenario has changed')
        expect(draft).to_have_value('Unsent local test draft')
        history(page, board, data)
    assert not sent, sent
    page.close()
    print('PASS', lang, 'offline forecast, local assistant and layout')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'),
                                     args=['--no-sandbox'])
        run(browser, 'en')
        run(browser, 'fr')
        browser.close()
        assert not errors, errors
