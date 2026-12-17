"""Layout sweep (1.55): on every page, in English and French, at phone, tablet and desktop widths, nothing may
overlap or stick out. It looks for a page wider than its screen, two controls on top of each other (the ILS and
Diagram buttons of the compact runway cards once were), a control cut off by its container, and a control without a
name. Demonstration data.
Usage: python3 e2e/layout_sweep.py [base_url] [essential|advanced]"""
import os, json, sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
MODE = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] in ('advanced', 'essential') else 'advanced'
VIEWS = ['overview', 'ops:compact', 'ops:cards', 'wx:metar', 'wx:taf', 'wx:disc', 'outlook', 'demand:demand', 'demand:gdp', 'demand:eval', 'demand:check', 'map', 'mail:gdp', 'mail:emer', 'mail:hub', 'liveatc', 'flightaware']
WIDTHS = [360, 390, 768, 820, 1024, 1180, 1366, 1920]
results = []

def check(name, cond, detail=''):
    results.append((name, bool(cond), detail)); print(('PASS' if cond else 'FAIL'), name, detail)

SCAN = r"""() => {
  const out = { overflow: 0, overlap: [], cut: [], noName: [] };
  const de = document.documentElement;
  out.overflow = de.scrollWidth - de.clientWidth;
  const hidden = el => { if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return true;
    const cd = el.closest('details:not([open])'); if (cd && !el.closest('summary')) return true;
    for (let p = el; p && p !== document.body; p = p.parentElement) { const cs = getComputedStyle(p); if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return true; if (p.getAttribute('aria-hidden') === 'true' && p.tagName !== 'svg') return true; } return false; };
  const clip = (el, re, own) => { let L = -1e9, T = -1e9, R = 1e9, B = 1e9;
    for (let p = el.parentElement; p; p = p.parentElement) { const cs = getComputedStyle(p); const o = cs.overflowX + cs.overflowY; if (re.test(o) && (!own || !/(auto|scroll)/.test(o))) { const q = p.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } }
    return [L, T, R, B]; };
  const cut = (r, c) => ({ l: Math.max(r.left, c[0]), t: Math.max(r.top, c[1]), r: Math.min(r.right, c[2]), b: Math.min(r.bottom, c[3]) });
  const nm = e => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 28);
  const where = e => { const c = e.closest('.rwcard, .panel, section, .drawer, table'); return c ? (c.id ? '#' + c.id : c.tagName.toLowerCase() + '.' + String(c.className).split(' ')[0]) : ''; };
  const ctl = [...document.querySelectorAll('button, a[href], input, select, textarea, summary, [role=button], [role=tab]')]
    .filter(e => !e.closest('.leaflet-container') && !e.closest('svg') && !hidden(e) && !e.disabled)
    .map(e => { const r = e.getBoundingClientRect(); const k = cut(r, clip(e, /(auto|scroll|hidden|clip)/, false)); const h = cut(r, clip(e, /(hidden|clip)/, true));
      return { e, ...k, w: k.r - k.l, h: k.b - k.t, fw: r.width, fh: r.height, hw: h.r - h.l, hh: h.b - h.t, fixed: getComputedStyle(e).position === 'fixed' }; }).filter(x => x.w > 1 && x.h > 1);
  for (const c of ctl) if (c.hw > 0 && c.hh > 0 && (c.fw - c.hw > 3 || c.fh - c.hh > 3)) out.cut.push(`"${nm(c.e)}" shows ${Math.round(c.hw)}×${Math.round(c.hh)} of ${Math.round(c.fw)}×${Math.round(c.fh)} in ${where(c.e)}`);
  for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) { const a = ctl[i], b = ctl[j];
    if (a.e.contains(b.e) || b.e.contains(a.e) || a.fixed !== b.fixed) continue;
    const la = a.e.closest('label'), lb = b.e.closest('label'); if (la && la === lb) continue;
    const w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    if (w > 2 && h > 2) out.overlap.push(`"${nm(a.e)}" × "${nm(b.e)}" in ${where(a.e)} [${Math.round(w)}×${Math.round(h)}]`); }
  for (const c of ctl) { const e = c.e; const lab = e.labels && e.labels.length ? e.labels[0].textContent.trim() : '';
    if (!nm(e) && !lab && !e.getAttribute('aria-labelledby')) out.noName.push(`${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]} in ${where(e)}`); }
  for (const k of ['overlap', 'cut', 'noName']) out[k] = [...new Set(out[k])];
  return out;
}"""

def prefs_for(view, lang):
    v, _, mode = view.partition(':')
    p = {"demo": True, "lang": lang, "experience": MODE, "theme": "light" if MODE == 'advanced' else "dark", "view": v, "timeMode": "utc"}
    if v == 'ops': p['rwDensity'] = mode
    if v == 'wx': p['wxTab'] = mode
    if v == 'demand': p['demandMode'] = mode; p['demandSel'] = 'CYYZ'
    if v == 'mail': p['mailTab'] = mode
    return p

found = {'overflow': {}, 'overlap': {}, 'cut': {}, 'noName': {}}
def add(kind, item, tag): found[kind].setdefault(item, []).append(tag)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    errors, scans = [], 0
    for touch in (False, True):
        # with a finger (tablet and phone widths) the controls are larger: the same checks again
        for lang in ('en', 'fr'):
            for view in (VIEWS if not touch else ['overview', 'ops:compact', 'ops:cards', 'wx:metar', 'demand:eval', 'demand:gdp', 'mail:gdp', 'liveatc', 'flightaware']):
                ctx = b.new_context(viewport={'width': 1440, 'height': 1000}, has_touch=touch); page = ctx.new_page()
                page.on('pageerror', lambda e: errors.append(f'{view}/{lang}: {str(e)[:140]}'))
                page.add_init_script(f"localStorage.setItem('vigie.v1', {json.dumps(json.dumps({'state': {'prefs': prefs_for(view, lang)}, 'version': 2}))});")
                page.goto(BASE); page.wait_for_selector('main .panel, main section')
                if MODE == 'essential' and view == 'ops:cards':
                    page.locator('#runways .panel-actions [role=radio]').first.click()
                page.evaluate('document.fonts.ready')
                time.sleep(.6)
                for w in ([390, 820, 1180] if touch else WIDTHS):
                    page.set_viewport_size({'width': w, 'height': 1000}); time.sleep(.17)
                    r = page.evaluate(SCAN); scans += 1
                    tag = f"{view}/{lang}@{w}{'/touch' if touch else ''}"
                    if r['overflow'] > 1: add('overflow', f"{r['overflow']} px", tag)
                    for k in ('overlap', 'cut', 'noName'):
                        for it in r[k]: add(k, it, tag)
                ctx.close()
    b.close()

def show(kind):
    return [f"{it} — {', '.join(tags[:4])}{' …' if len(tags) > 4 else ''}" for it, tags in list(found[kind].items())[:8]]

check(f'Every page was scanned ({scans} page × language × width combinations)', scans >= 2 * len(VIEWS) * len(WIDTHS))
check('No page is wider than its screen', not found['overflow'], show('overflow'))
check('No two controls overlap', not found['overlap'], show('overlap'))
check('No control is cut off by its container', not found['cut'], show('cut'))
check('Every control has a name', not found['noName'], show('noName'))
check('No page errors', not errors, errors[:3])
ok = sum(1 for _, c, _ in results if c)
print(f'\n{ok}/{len(results)} passed')
sys.exit(0 if ok == len(results) else 1)
