"""The strict script policy of vercel.json (served by the local server too): every section opens without a violation, code
that is not Vigie's own is refused, and what Vigie needs still works. Demo data; outside hosts are answered here.
Usage: python3 e2e/csp.py [base_url]
"""
import json
import os
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:8787'
PNG = bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082')
VIEWS = ['overview', 'ops', 'notams', 'shift', 'wx', 'outlook', 'demand', 'map', 'mail', 'liveatc', 'flightaware']
results = []


def check(name, ok, detail=''):
    results.append(bool(ok))
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else f'  — {detail}'))


PROBE = """async () => {
  const out = {};
  const s = document.createElement('script'); s.textContent = 'window.__injected = 1'; document.head.append(s);
  out.inline = !!window.__injected;
  out.outside = await new Promise(r => { const s = document.createElement('script'); s.src = 'https://outside.example/x.js'; s.onload = () => r(true); s.onerror = () => r(false); document.head.append(s); });
  const reach = u => fetch(u, { mode: 'no-cors' }).then(() => true, () => false);
  out.send = await reach('https://outside.example/');
  out.needed = {};
  for (const u of ['https://huggingface.co/a', 'https://cas-bridge.xethub.hf.co/a', 'https://api.upmeet.ai/a', 'https://x.s3.us-east-1.amazonaws.com/a'])
    out.needed[u] = await reach(u);
  out.wasm = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => true, () => false);
  return out;
}"""

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/google-chrome'), args=['--no-sandbox'])

    def open_view(view):
        page = browser.new_context(viewport={'width': 1440, 'height': 900}, service_workers='block').new_page()
        broken = []
        page.on('console', lambda m: broken.append(m.text[:200]) if 'Content Security Policy' in m.text else None)
        page.on('pageerror', lambda e: broken.append(str(e)))
        page.route('**/*', lambda r: r.fallback() if r.request.url.startswith(BASE) else r.fulfill(body=PNG, content_type='image/png'))
        state = {'state': {'prefs': {'demo': True, 'lang': 'en', 'view': view}}, 'version': 2}
        page.add_init_script(f"localStorage.setItem('vigie.v1',{json.dumps(json.dumps(state))})")
        answer = page.goto(BASE)
        page.wait_for_timeout(1200)
        return page, broken, answer

    for view in VIEWS:
        page, broken, answer = open_view(view)
        if view == 'overview':
            policy = answer.headers.get('content-security-policy', '')
            check('The page carries the policy, without unsafe-inline or unsafe-eval for scripts',
                  "script-src 'self' 'wasm-unsafe-eval';" in policy, policy)
        if view == 'map':
            boxes = page.locator('.lyr input[type=checkbox]')
            for i in range(boxes.count()):
                if boxes.nth(i).is_visible() and boxes.nth(i).is_enabled():
                    boxes.nth(i).check()
            page.wait_for_timeout(1200)
        check(f'{view}: nothing refused by the policy', not broken, broken[:3])
        page.context.close()

    page, broken, _ = open_view('overview')
    out = page.evaluate(PROBE)
    check('A script added to the page, or from another site, does not run', not out['inline'] and not out['outside'], out)
    check('Nothing can be sent to a site that is not listed', not out['send'], out)
    check('Speech model, webinar service and WebAssembly stay available', all(out['needed'].values()) and out['wasm'], out)
    browser.close()

print(f'{sum(results)}/{len(results)} passed')
sys.exit(0 if all(results) else 1)
