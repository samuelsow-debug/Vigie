"""Run on dist with simulated feeds and a mock AI endpoint. Never transmits recordings."""
import io
import json
import os
import sys
import zipfile
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
vtt='WEBVTT\n\n1\n00:01:02.000 --> 00:01:08.000\n<v Toronto>CYYZ ARR 05 AAR 32</v>'
body='CYYZ:\n• ARR 05 AAR32\n• VMC\n• TWY B clsd fm 1600Z'


def run(browser,w,h,fr):
    p=browser.new_page(viewport=dict(width=w,height=h),is_mobile=w<1200,has_touch=w<1200)
    p.set_default_timeout(6000)
    errors,requests=[],[]
    provider='claude' if fr else 'openai'
    headers=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def route(r):
        url=r.request.url
        if url==base+'/api/ocr?what=webinar':
            headers.append(r.request.headers.get('x-vigie-ai'))
            requests.append(r.request.post_data_json)
            if len(requests)==2:
                r.fulfill(status=502,json={})
            else:
                r.fulfill(json=dict(body=body,withheld=1,evidence=[dict(station='CYYZ',line='ARR 05 AAR32',quote='CYYZ ARR 05 AAR 32')]))
        elif url.startswith('blob:') or (urlsplit(url).netloc==urlsplit(base).netloc and '/api/' not in url):r.continue_()
        else:r.abort()
    p.route('**/*',route)
    prefs=dict(lang='fr' if fr else 'en',theme='dark' if fr else 'light',view='shift',demo=True,
               airports=['CYUL','CYYZ','CYYC','CYVR'],selected='CYUL',refreshSec=0)
    if fr: prefs['aiProvider']=provider
    state=json.dumps(dict(state=dict(prefs=prefs),version=2))
    p.add_init_script(f"localStorage.setItem('vigie.v1',{json.dumps(state)})")
    p.goto(base+'/?view=shift&brief=webinar')
    loc=p.locator
    click=lambda x:x.tap() if w<1200 else x.click()
    button=lambda en,f:p.get_by_role('button',name=f if fr else en,exact=True)
    expect(loc('.webinar')).to_be_visible()
    generate=button('Generate email','Générer le courriel')
    expect(generate).to_be_disabled()
    picker=loc('.web-input input[accept*="vtt"]')
    picker.set_input_files(dict(name='webinar.vtt',mimeType='text/vtt',buffer=vtt.encode()))
    source=loc('#web-transcript')
    notes=loc('#web-notes')
    email=loc('.web-draft textarea')
    expect(source).to_have_value('Toronto · CYYZ ARR 05 AAR 32')
    doc=io.BytesIO()
    with zipfile.ZipFile(doc,'w') as z:
        z.writestr('word/document.xml','<w:document xmlns:w="urn:example"><w:p><w:r><w:t>VMC</w:t></w:r></w:p></w:document>')
    picker.set_input_files(dict(name='extra.docx',mimeType='application/octet-stream',buffer=doc.getvalue()))
    expect(source).to_have_value('Toronto · CYYZ ARR 05 AAR 32\nVMC')
    notes.fill('TWY B clsd fm 1600Z')
    assert not requests
    click(generate)
    expect(email).to_have_value(body)
    assert headers==[provider]
    assert requests==[{'source':source.input_value()+'\n\n'+notes.input_value()}]
    click(loc('.web-draft summary').first)
    expect(loc('.web-proof')).to_contain_text('CYYZ ARR 05 AAR 32')
    assert loc('html').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    assert loc('.webinar').evaluate('e=>e.scrollWidth<=e.clientWidth+1'),w
    if os.getenv('SHOTS'):p.screenshot(path=f'../web{w}filled.png')
    email.fill(body+'\n• Checked')
    notes.fill('TWY B clsd fm 1700Z')
    expect(loc('.web-draft .web-warn').first).to_contain_text('modifiée' if fr else 'changed')
    click(generate)
    assert len(requests)==1
    click(button('Replace current draft','Remplacer le brouillon'))
    expect(loc('.web-draft [role=alert]')).to_be_visible()
    assert headers==[provider,provider]
    expect(email).to_have_value(body+'\n• Checked')
    if w==1440:
        with p.expect_download() as task:click(button('Save .eml','Enregistrer .eml'))
        saved=task.value.path().read_text()
        assert saved.endswith(body+'\n• Checked') and 'X-Unsent: 1' in saved
    click(loc('.sidebar .nav button',has_text='Emails' if not fr else 'Courriels')) if w>=1200 else click(loc('.call-scopes button').first)
    if w>=1200:click(button('Webinar email →','Courriel du webinaire →'))
    else:click(loc('.call-scopes button',has_text='Courriel du webinaire' if fr else 'Webinar email'))
    expect(email).to_have_value(body+'\n• Checked')
    assert 'TWY B clsd' not in p.evaluate('JSON.stringify(localStorage)')
    click(loc('.web-source').get_by_role('button',name='Effacer' if fr else 'Clear',exact=True))
    click(button('Confirm clear','Confirmer'))
    expect(email).to_have_value('')
    expect(source).to_have_value('')
    assert not errors, errors
    print('PASS',w,fr,'import + raw notes, editable email, verification, retry safety, navigation, privacy')
    p.close()


with sync_playwright() as pw:
    browser=pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.getenv('CHROME_BIN'),args=['--no-sandbox'])
    for args in [(1440,960,False),(820,1180,True),(390,844,False)]:run(browser,*args)
    browser.close()
