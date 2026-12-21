"""Exercise screenshot handling with a fully local, mocked reader. No image leaves the browser test."""
from playwright.sync_api import expect, sync_playwright
from urllib.parse import urlsplit
from pathlib import Path
import base64
import csv
import json
import os
import sys

base = sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'


def test(b,w,h,fr):
    page=b.new_page(viewport={'width':w,'height':h},is_mobile=w<1200,has_touch=w<1200)
    page.set_default_timeout(8000)
    errors, sent = [], []
    provider='claude' if fr else 'openai'
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.clock.set_fixed_time('2026-12-18T12:03:00Z')
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith('blob:') or urlsplit(r.request.url).netloc == urlsplit(base).netloc
               and not urlsplit(r.request.url).path.startswith('/api/') else r.abort())
    data = """plan,mode,fromZ,untilZ,aar,dep,arrRwy,depRwy,wind,mrs,intervalSec,dpd,primary,secondary
Alpha,Single,1100,1200,36,42,05,06L,,,,,,
Bravo,Dual,1300,1430,42,42,05/06L,05,,,,,,
Charlie,Trial,1430,1900,42,28,05/06L,05,,,,,,"""
    cards=dict(airport='',timeBasis='',date='2026-12-18',rows=list(csv.DictReader(data.splitlines())))
    def mock(r):
        assert r.request.headers.get('x-vigie-ai')==provider
        body=r.request.post_data_json
        blob=base64.b64decode(body['image'],validate=True)
        sent.append((body['mediaType'],len(blob),len(r.request.post_data_buffer)))
        assert set(body.keys())=={'image','mediaType'}
        assert 0<len(blob)<=2800000 and len(r.request.post_data_buffer)<3800000
        r.fulfill(json=cards)
    page.route('**/api/ocr?what=cpt',mock)
    state=json.dumps(dict(version=2,state=dict(prefs=dict(demo=True,aiProvider=provider,lang='fr' if fr else 'en',theme='dark' if fr else 'light',
        airports=['CYUL','CYYZ','CYYC','CYVR'],selected='CYUL',view='ops',refreshSec=0))))
    page.add_init_script(f"localStorage.setItem('vigie.v1',{json.dumps(state)})")
    page.goto(base+'/?view=demand&cpt=CYYZ')
    loc=page.locator
    btn=lambda en,f:page.get_by_role('button',name=f if fr else en,exact=True)
    click=lambda n: n.tap() if w<1200 else n.click()
    expect(loc('.cp-shot')).to_be_visible()
    file=loc('.cp-shot input')
    read=btn('Read screenshot','Lire la capture')
    paste=btn('Paste screenshot','Coller une capture')
    if w==1440:
        # Create a large, incompressible image on the client and paste via the actual event listener.
        size=page.evaluate("""async () => {
            const c=document.createElement('canvas'); c.width=3200;c.height=2000;
            const ctx=c.getContext('2d'); const data=ctx.createImageData(c.width,c.height);
            for(let i=0;i<data.data.length;i+=4) {
                data.data[i]=Math.random()*255; data.data[i+1]=Math.random()*255;
                data.data[i+2]=Math.random()*255; data.data[i+3]=255;
            }
            ctx.putImageData(data,0,0);
            const file=new File([await new Promise(r=>c.toBlob(r))],'noise.png',{type:'image/png'});
            const ev=new Event('paste',{bubbles:true,cancelable:true});
            Object.defineProperty(ev,'clipboardData',{value:{files:[file]}});
            document.body.dispatchEvent(ev);return ev.defaultPrevented ? file.size : 0;
        }""")
        assert 4500000<size<25*1024**2,size
    else:
        img = Path(os.environ['CPT_SAMPLE']).read_bytes() if os.getenv('CPT_SAMPLE') else page.screenshot()
        size=len(img)
        if w==820:
            file.set_input_files(dict(name='test.png',mimeType='image/png',buffer=img))
        else:
            page.evaluate("""data=>{
                const blob=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'});
                Object.defineProperty(navigator,'clipboard',{value:{read:async()=>[
                   {types:['image/png'],getType:async()=>blob}
                ]}});
            }""",base64.b64encode(img).decode())
            click(paste)
    expect(read).to_be_enabled()
    expect(loc('.cp-shot')).to_contain_text('Claude' if fr else 'OpenAI')
    assert not sent
    click(read)
    use=btn('Use as draft','Utiliser comme brouillon')
    expect(use).to_be_visible(timeout=15000)
    assert len(sent)==1
    expect(loc('.cp-row')).to_have_count(0)
    expect(loc('.cp-shot .cp-warning')).to_contain_text('CYYZ')
    assert loc('html').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    assert loc('.cpt').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    if os.getenv("SHOTS"):
        loc('.cp-shot').screenshot(path=f'../Screen{w}.png')
    click(use)
    expect(loc('.cp-row')).to_have_count(3)
    expect(loc('.cp-strip .gap')).to_contain_text('1200–1300Z')
    expect(loc('.cp-reviewed')).to_have_count(0)
    loc('.cp-row').first.locator('input').first.fill('Edited')
    click(btn('Mark as reviewed','Marquer comme vérifié'))
    expect(loc('.cp-preview')).to_have_count(0)
    expect(loc('.cp-reviewed')).to_be_visible()
    if w==1440:
        # Reject oversize pastes without affecting existing data.
        page.evaluate("""()=>{
          const file=new File([new Uint8Array(25*1024*1024+1)],'big.png',{type:'image/png'});
          const e=new Event('paste',{bubbles:true,cancelable:true});
          Object.defineProperty(e,'clipboardData',{value:{files:[file]}}); document.dispatchEvent(e);
        }""")
        expect(loc('.cp-shot [role=alert]')).to_contain_text('25 MB')
        assert len(sent)==1
        img=page.screenshot()
    cards['airport']='CYUL'
    file.set_input_files(dict(name='test.png',mimeType='image/png',buffer=img))
    click(read)
    expect(loc('.cp-shot [role=alert]')).to_contain_text('CYUL')
    expect(loc('.cp-strip')).to_contain_text('Edited')
    cards['airport']='CYYZ'
    click(read)
    replace=btn('Replace plans with draft','Remplacer par un brouillon')
    expect(replace).to_be_visible()
    expect(loc('.cp-reviewed')).to_be_visible()
    expect(loc('.cp-strip')).to_contain_text('Edited')
    click(replace)
    expect(loc('.cp-reviewed')).to_have_count(0)
    expect(loc('.cp-strip')).not_to_contain_text('Edited')
    click(loc('.cp-airports button',has_text='CYVR'))
    expect(loc('.cp-shot img')).to_have_count(0)
    expect(loc('.cp-row')).to_have_count(0)
    assert not errors,errors
    print('PASS',w,fr,'preview, OCR draft, gap, review, mismatch, replacement, reset. Bytes',size,'=>',sent[0])
    page.close()


with sync_playwright() as pw:
    b=pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv("AS_WEBKIT") else pw.chromium.launch(
        executable_path=os.getenv("CHROME_BIN"),args=['--no-sandbox'])
    for args in [(820,1180,True),(390,844,False),(1440,900,False)]:
        test(b,*args)
    b.close()
