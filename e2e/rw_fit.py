"""Runway cards fit their own width (cards and compact, 1 to 4 per row). Usage: python3 e2e/rw_fit.py [base_url] [outdir]"""
import json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/shots'
results = []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)

# For every card: each block of the top row, the action buttons and the crosswind bar must end inside the card.
CLIPPED = """() => {
  const out = [];
  for (const card of document.querySelectorAll('.rwcard')) {
    const r = card.getBoundingClientRect();
    const els = card.querySelectorAll('.rwc-top > *, .rwc-actions .btn, .rwc-side > *, .rwc-xw > *, .lim-pill');
    for (const el of els) {
      const b = el.getBoundingClientRect();
      if (b.width && (b.right > r.right - 4 || b.left < r.left)) out.push(`${card.id}: ${el.className || el.tagName} ${Math.round(b.right - r.right)}px`);
    }
    // blocks of the top row must not run into each other
    const kids = [...card.querySelectorAll('.rwc-top > *')].filter(k => k.getBoundingClientRect().width);
    for (const k of kids) {
      const kb = k.getBoundingClientRect();
      for (const d of k.querySelectorAll('*')) {
        const db = d.getBoundingClientRect();
        if (!db.width || getComputedStyle(d).position === 'absolute') continue;
        const hit = kids.find(o => o !== k && !o.contains(d) && (() => { const ob = o.getBoundingClientRect(); return db.right > ob.left + 2 && db.left < ob.right - 2 && db.bottom > ob.top + 2 && db.top < ob.bottom - 2; })());
        if (hit) { out.push(`${card.id}: ${k.className} overlaps ${hit.className}`); break; }
      }
    }
  }
  return out;
}"""

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    errors = []
    for w, h in [(3440, 1300), (2960, 1200), (2560, 1100), (1920, 1080), (1440, 900), (1180, 820), (1024, 1366), (390, 844)]:
        for density in ['compact', 'cards']:
            ctx = b.new_context(viewport={'width': w, 'height': h})
            page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
            st = {"state": {"prefs": {"demo": True, "lang": "en", "theme": "light", "view": "ops", "rwDensity": density}}, "version": 2}
            page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps(st))});")
            page.goto(BASE); page.wait_for_selector('.rwcard .rwc-actions .btn'); time.sleep(.8)
            per_row = page.evaluate("() => { const ys = [...document.querySelectorAll('.rwcard')].map(c => Math.round(c.getBoundingClientRect().top)); return ys.filter(y => y === ys[0]).length; }")
            bad = page.evaluate(CLIPPED)
            check(f'{w}px {density}: nothing clipped ({per_row} per row)', not bad, '; '.join(bad[:4]))
            if w in (3440, 2960, 2560, 1440) or (w == 390 and density == 'compact'):
                page.locator('.rw-list').screenshot(path=f'{OUT}/fit-{w}-{density}.png')
            if w == 3440 and density == 'compact':
                # open the crosswind panel inside a narrow card: calculator stacked under the graphic, no clipping
                page.locator('#rw-CYYZ .rwc-cxw').click(); page.wait_for_selector('#rw-CYYZ .calc'); time.sleep(.3)
                cw = page.evaluate("() => { const c = document.querySelector('#rw-CYYZ'); const k = c.querySelector('.calc'); return [c.getBoundingClientRect().right, k.getBoundingClientRect().right, k.scrollWidth - k.clientWidth]; }")
                check('calculator fits inside a quarter-width card', cw[1] <= cw[0] and cw[2] <= 1, str(cw))
                page.locator('#rw-CYYZ').screenshot(path=f'{OUT}/fit-3440-calc.png')
            ctx.close()
    check('no page errors', not errors, '; '.join(errors[:3]))
    b.close()

failed = [r for r in results if not r[1]]
print(f'{len(results) - len(failed)}/{len(results)} passed')
sys.exit(1 if failed else 0)
