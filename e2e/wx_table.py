"""Weather table (Airport weather, Stack) with long values (1.55.1): "15 SM (24 km)", "206°M 20G40kt", a TAF with
several changes. At the widths of an iPad Pro, an iPad and desktops, in English and French, with kilometres shown or
not, no text may run into another column or past the edge of its row. With a much wider font (as some devices have),
the rows are stacked instead. Invented METARs and TAFs, served by the test.
Usage: python3 e2e/wx_table.py [base_url] [outdir]"""
import json, os, re, subprocess, sys, time
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/shots'
SIZES = [(1366, 1024), (1440, 900), (1300, 900), (1920, 1080), (1180, 820)]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
results = []
def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)
IDS = ['CYYT', 'CYHZ', 'CYUL', 'CYOW', 'CYYZ', 'CYWG', 'CYEG', 'CYYC', 'CYVR']
now = datetime.now(timezone.utc); ob = now - timedelta(minutes=11)
t = lambda d: d.strftime('%d%H%MZ')
vh = lambda d: d.strftime('%d%H')
h0 = now.replace(minute=0, second=0, microsecond=0)
METAR = {
  'CYYT': f'METAR CYYT {t(ob)} 34009KT 15SM -SHSN BKN012 OVC025 M01/M03 A2997',
  'CYHZ': f'METAR CYHZ {t(ob)} 19020G40KT 4SM -RA BR OVC006 10/10 A2935',
  'CYUL': f'METAR CYUL {t(ob)} 26024G29KT 15SM FEW040 02/M04 A2976',
  'CYOW': f'METAR CYOW {t(ob)} 26010G16KT 15SM SCT045 00/M05 A2983',
  'CYYZ': f'METAR CYYZ {t(ob)} 26009KT 15SM BKN050 02/M01 A3004',
  'CYWG': f'METAR CYWG {t(ob)} 24004KT 15SM BKN230 M09/M10 A2986',
  'CYEG': f'METAR CYEG {t(ob)} 19009KT 20SM BKN230 M01/M06 A2979',
  'CYYC': f'SPECI CYYC {t(ob + timedelta(minutes=1))} 23006KT 15SM FEW200 02/M09 A2986',
  'CYVR': f'METAR CYVR {t(ob)} 09012G22KT 2 1/2SM -RA BR BKN008 OVC015 07/06 A2990',
}
TAF = {
  'CYHZ': f'TAF CYHZ {t(h0 - timedelta(hours=1))} {vh(h0)}/{vh(h0 + timedelta(hours=24))} 19020G35KT 1/2SM RA FG VV002 TEMPO {vh(h0)}/{vh(h0 + timedelta(hours=2))} 1/4SM FG VV001 FM{t(h0 + timedelta(hours=1))[:-1]} 20015KT 2SM -RA BR OVC006 FM{t(h0 + timedelta(hours=3))[:-1]} 22012KT 5SM BR OVC020',
  'CYOW': f'TAF CYOW {t(h0 - timedelta(hours=1))} {vh(h0)}/{vh(h0 + timedelta(hours=24))} 26010G20KT P6SM SCT040 PROB30 {vh(h0)}/{vh(h0 + timedelta(hours=3))} 2SM -SN OVC008',
  'CYYZ': f'TAF CYYZ {t(h0 - timedelta(hours=1))} {vh(h0)}/{vh(h0 + timedelta(hours=30))} 26010KT P6SM BKN050 TEMPO {vh(h0)}/{vh(h0 + timedelta(hours=2))} 5SM -SN BKN025',
}
wx = json.loads(subprocess.run(['npx', 'tsx', 'e2e/wx_fixture.ts'], cwd=ROOT, input=json.dumps({'metar': METAR, 'taf': TAF}), capture_output=True, text=True, check=True).stdout)
FX = json.loads(subprocess.run(['npx', 'tsx', 'e2e/feed_fixture.ts', ','.join(IDS)], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
TEXT = r"""() => {
  const els = [...document.querySelectorAll('.wxs-head > span, .wxs-main > span')];
  const boxes = []; const rng = document.createRange();
  for (const e of els) { const row = e.closest('.wxs-main, .wxs-head'); const ri = [...document.querySelectorAll('.wxs-main, .wxs-head')].indexOf(row);
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (!n.textContent.trim()) continue; rng.selectNodeContents(n);
      for (const r of rng.getClientRects()) if (r.width > 1) boxes.push({ ri, cell: els.indexOf(e), txt: n.textContent.trim().slice(0, 16), l: r.left, r: r.right, t: r.top, b: r.bottom }); } }
  const hits = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = boxes[i], b = boxes[j]; if (a.cell === b.cell) continue;
    const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t); if (w > 1 && h > 2) hits.push(`"${a.txt}" × "${b.txt}" (${Math.round(w)} px)`); }
  // text running past the right edge of its row
  const cut = []; for (const b of boxes) { const row = [...document.querySelectorAll('.wxs-main, .wxs-head')][b.ri]; const rr = row.closest('.wxs-row, .wxs-head').getBoundingClientRect(); if (b.r > rr.right - 1) cut.push(`"${b.txt}" +${Math.round(b.r - rr.right)} px`); }
  const de = document.documentElement;
  return { hits: [...new Set(hits)], cut: [...new Set(cut)], overflow: de.scrollWidth - de.clientWidth, cols: getComputedStyle(document.querySelector('.wxs-main')).gridTemplateColumns };
}"""
def run(b, W, H, lang, metres, stress=False):
    ctx = b.new_context(viewport={'width': W, 'height': H}, has_touch=True); pg = ctx.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    js = lambda body: dict(status=200, content_type='application/json', body=json.dumps(body))
    pg.route(re.compile(r'/api/wx\?'), lambda r: r.fulfill(**js(wx)))
    pg.route(re.compile(r'/api/atis\?'), lambda r: r.fulfill(**js(FX['atis'])))
    pg.route(re.compile(r'/api/notam\?'), lambda r: r.fulfill(**js(FX['notam'])))
    prefs = {'demo': False, 'lang': lang, 'theme': 'light', 'view': 'wx', 'wxLayout': 'stack', 'timeMode': 'utc', 'airports': IDS, 'visMetres': metres, 'magnetic': True, 'refreshSec': 0}
    pg.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps({'state': {'prefs': prefs}, 'version': 2}))});")
    pg.goto(BASE); pg.wait_for_selector('.wxs-main'); time.sleep(1.2)
    if stress: pg.add_style_tag(content='.wxs * { letter-spacing: .09em !important; }'); time.sleep(.8)
    r = pg.evaluate(TEXT); r['layout'] = pg.locator('.wxs').get_attribute('data-wxs-layout'); r['errs'] = errs
    r['vis'] = pg.locator('#wxs-CYYZ .wxs-main > span').nth(3).inner_text().replace('\n', ' / ')
    r['head'] = pg.locator('.wxs-head').is_visible()
    if W == 1366 and not stress: pg.screenshot(path=f"{OUT}/wx-table-{W}-{lang}{'-km' if metres else ''}.png")
    ctx.close()
    return r

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    for lang in ('en', 'fr'):
        for metres in (True, False):
            for (W, H) in SIZES:
                r = run(b, W, H, lang, metres)
                tag = f"{W}x{H} {lang}{' km' if metres else ''} [{r['layout']}{'' if r['head'] else ', narrow'}]"
                check(f'{tag}: no text runs into another column', not r['hits'], r['hits'][:3])
                check(f'{tag}: nothing past the edge of its row, no sideways scroll', not r['cut'] and r['overflow'] <= 0, (r['cut'][:3], r['overflow']))
                if W == 1366: check(f'{tag}: the table is kept at the iPad Pro width, kilometres on their own line', r['layout'] == 'table' and r['head'] and r['vis'] == ('15 SM / (24 km)' if metres else '15 SM'), r['vis'])
                check(f'{tag}: no page errors', not r['errs'], r['errs'][:2])
    r = run(b, 1366, 1024, 'en', True, stress=True)
    check('A much wider font at 1366 px: the rows are stacked instead of cut', r['layout'] == 'stacked' and not r['hits'] and not r['cut'], (r['layout'], r['hits'][:2], r['cut'][:2]))
    r = run(b, 1920, 1080, 'en', True, stress=True)
    check('…while a wide screen keeps the table', r['layout'] == 'table' and not r['hits'] and not r['cut'], (r['layout'], r['cut'][:2]))
    b.close()
ok = sum(1 for _, c, _ in results if c)
print(f'\n{ok}/{len(results)} passed')
sys.exit(0 if ok == len(results) else 1)
