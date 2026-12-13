"""Side menu: removing airports from the monitoring scope (Edit mode, Undo, last airport kept). Demo data.
Usage: python3 e2e/scope_edit.py [base_url]"""
import os, json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
res = []
def check(name, cond, detail=''):
    res.append((name, bool(cond))); print(('PASS' if cond else 'FAIL'), name, ('— ' + str(detail)) if detail else '')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    errs = []
    for lang in ['en']:
        ctx = b.new_context(viewport={'width': 1440, 'height': 1000})
        page = ctx.new_page()
        page.on('pageerror', lambda e: errs.append(str(e)))
        st = {'state': {'prefs': {'lang': lang, 'view': 'ops', 'demo': True, 'selected': 'CYQM'}}, 'version': 2}
        page.add_init_script(f"if (!sessionStorage.getItem('seeded')) {{ localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))}); sessionStorage.setItem('seeded', '1'); }}")
        page.goto(BASE + '/', wait_until='networkidle'); time.sleep(1)
        codes = lambda: [x.inner_text().strip() for x in page.locator('.scope li .sc-code').all()]
        before = codes()
        check('No remove buttons until Edit is pressed', page.locator('.sc-remove').count() == 0 and page.locator('.sc-grip').count() == len(before))
        page.get_by_role('button', name='Edit', exact=True).click(); time.sleep(.2)
        check('Edit shows a remove button per airport (in place of the drag handle)', page.locator('.sc-remove').count() == len(before) and page.locator('.sc-grip').count() == 0)
        page.get_by_role('button', name='Remove CYQM from the list').click(); time.sleep(.4)
        after = codes()
        check('Removing CYQM takes it off the list', 'CYQM' not in after and len(after) == len(before) - 1, after)
        check('Count updates', page.locator('.scope-n').inner_text().strip().endswith(f'/{len(after)}'))
        check('An Undo appears', page.locator('.scope-undo').inner_text().startswith('CYQM removed'))
        check('Selection moves off the removed airport', page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.selected") != 'CYQM')
        page.locator('.scope-undo button').click(); time.sleep(.3)
        check('Undo puts it back at the same place and re-selects it', codes() == before and page.evaluate("JSON.parse(localStorage.getItem('vigie.v1')).state.prefs.selected") == 'CYQM')
        page.get_by_role('button', name='Remove CYWG from the list').click(); time.sleep(.3)
        page.get_by_role('button', name='Done').click(); time.sleep(.2)
        page.reload(wait_until='networkidle'); time.sleep(.8)
        check('A removal is kept after reload', 'CYWG' not in codes() and page.locator('.sc-remove').count() == 0)
        page.get_by_role('button', name='Edit', exact=True).click(); time.sleep(.2)
        for c in codes()[:-1]:
            page.get_by_role('button', name=f'Remove {c} from the list').click(); time.sleep(.1)
        last = codes()
        check('The last airport cannot be removed', len(last) == 1 and page.locator('.sc-remove').first.is_disabled())
        page.locator('.scope-acts button', has_text='+').click(); time.sleep(.3)
        check('Airports can still be added back (+ Add)', page.locator('.modal, [role=dialog]').count() >= 1)
        ctx.close()
    check('No page errors', not errs, errs)
    b.close()
print(f"\n{sum(1 for _, ok in res if ok)}/{len(res)} passed")
sys.exit(0 if all(ok for _, ok in res) else 1)
