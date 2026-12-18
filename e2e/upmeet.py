"""Offline Upmeet test. All provider calls, uploads and credentials are simulated."""
import json
import os
import sys
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

base=sys.argv[1] if len(sys.argv)>1 else 'http://127.0.0.1:8787'
token='dummy-token-for-browser-test'
link='https://teams.microsoft.com/meet/123456789?p=sample'
body='CYYZ:\n• ARR 05 AAR32\n• VMC'
text='CYYZ arrivals 05, AAR 32, VMC.'
cors={'access-control-allow-origin':'*','access-control-allow-headers':'X-Api-Token,content-type',
      'access-control-allow-methods':'GET,POST,PUT,OPTIONS'}


def run(browser,w,h,fr):
    p=browser.new_page(viewport=dict(width=w,height=h),is_mobile=w<1200,has_touch=w<1200)
    p.set_default_timeout(6500)
    errors,calls,uploads=[],[],[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    demo=dict(id=1,name='Mock webinar',createdAt='2026-12-18T12:45:00Z',status='finished',summary=dict(text=body))
    def route(r):
        req=r.request
        u=urlsplit(req.url)
        if req.method=='OPTIONS':
            r.fulfill(status=204,headers=cors)
            return
        headers=req.all_headers()
        if u.hostname=='api.upmeet.ai':
            assert headers.get('x-api-token')==token and token not in req.url and token not in (req.post_data or '')
            calls.append((req.method,u.path))
            if u.path=='/meetings':
                data=dict(meetings=[demo],totalPages=1)
            elif u.path=='/meetings/create':
                data_in=req.post_data_json
                if 'url' in data_in:
                    assert data_in['url']==link and 'AAR32' in data_in['summaryPrompt']['prompt']
                    data=dict(meeting=dict(demo,id=2,status='pending'))
                else:
                    assert data_in['platformId']==6 and data_in['uploadId']==8 and 'summaryPrompt' not in data_in
                    data=dict(meeting=dict(demo,id=3))
            elif u.path=='/meetings/2':
                recording=('POST','/meetings/2/end') not in calls
                data=dict(meeting=dict(demo,id=2,status='in_progress' if recording else 'finished',joinedAt=demo['createdAt']))
            elif u.path=='/meetings/2/end':data={}
            elif u.path=='/meetings/1':data=dict(meeting=demo)
            elif u.path.endswith('/full-transcription'):data=dict(fullTranscription=dict(text=text))
            elif u.path=='/uploads/create':data=dict(upload=dict(id=8,putUrl='https://s3.eu-west-1.amazonaws.com/upmeet-user-uploads/example'))
            else:raise AssertionError(u.path)
            r.fulfill(headers=cors,json=data)
            return
        assert 'x-api-token' not in headers
        if u.hostname=='s3.eu-west-1.amazonaws.com':
            uploads.append(req.method)
            r.fulfill(status=200,headers=cors,body='')
        elif req.url.startswith('blob:') or (u.netloc==urlsplit(base).netloc and '/api/' not in u.path):r.continue_()
        else:
            if u.path=='/api/ocr':errors.append('unexpected Claude call')
            r.abort()
    p.route('**/*',route)
    prefs=dict(lang='fr' if fr else 'en',theme='dark' if fr else 'light',view='shift',demo=True,
               airports=['CYUL','CYYZ','CYYC','CYVR'],selected='CYUL',refreshSec=0)
    state=json.dumps(dict(state=dict(prefs=prefs),version=2))
    p.add_init_script(f"localStorage.setItem('vigie.v1',{json.dumps(state)})")
    p.goto(base+'/?view=shift&brief=webinar&source=upmeet')
    loc=p.locator
    panel=loc('.up-panel')
    key=panel.locator('input[type=password]')
    draft=loc('.web-draft textarea')
    src=loc('#web-transcript')
    click=lambda x:x.tap() if w<1200 else x.click()
    button=lambda en,f:panel.get_by_role('button',name=f if fr else en,exact=True)
    def check():
        assert loc('.webinar').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        assert panel.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        storage=p.evaluate('JSON.stringify([localStorage,sessionStorage])')
        assert all(v not in storage for v in [text,token,link,'Mock webinar'])
    expect(key).to_be_visible()
    key.fill(token)
    assert not calls
    click(button('Connect','Connecter'))
    expect(loc('.up-list button')).to_be_visible()
    assert calls==[('GET','/meetings')]
    check()
    click(button('Record Teams','Enregistrer Teams'))
    send=button('Send Upmeet to Teams now','Envoyer Upmeet dans Teams maintenant')
    join=panel.locator('input[type=url]')
    consent=panel.locator('input[type=checkbox]').last
    join.fill('https://example.com/meet/1234')
    expect(consent).to_be_disabled()
    join.fill(link)
    expect(send).to_be_disabled()
    click(consent)
    expect(send).to_be_enabled()
    assert len(calls)==1
    check()
    if os.getenv('UPMEET_SCREENSHOTS'):
        loc('.webinar').scroll_into_view_if_needed()
        panel.screenshot(path=f'../up{w}.png')
    click(send)
    refresh=button('Refresh','Actualiser')
    expect(loc('.up-title')).to_contain_text('Connexion' if fr else 'Joining')
    click(refresh)
    expect(loc('.up-title')).to_contain_text('Enregistrement en cours' if fr else 'Recording')
    click(button('Stop Upmeet recording','Arrêter l’enregistrement Upmeet'))
    assert calls.count(('POST','/meetings/create'))==1 and ('POST','/meetings/2/end') not in calls
    click(button('Confirm stop','Confirmer l’arrêt'))
    expect(loc('.up-title')).to_contain_text('En attente' if fr else 'Queued')
    click(refresh)
    apply=button('Use recap as draft','Utiliser le résumé comme brouillon')
    click(apply)
    expect(draft).to_have_value(body)
    expect(src).to_have_value('')
    draft.fill('My edit')
    click(apply)
    expect(draft).to_have_value('My edit')
    click(button('Replace email draft','Remplacer le brouillon'))
    expect(draft).to_have_value(body)
    click(button('Get transcript','Récupérer la transcription'))
    click(button('Use transcript','Utiliser la transcription'))
    expect(src).to_have_value(text)
    check()
    back=button('← My meetings','← Mes réunions')
    click(back)
    expect(loc('.up-list button')).to_have_count(1)
    click(loc('.up-list button'))
    expect(apply).to_be_visible()
    click(back)
    click(button('Upload recording','Envoyer un fichier'))
    panel.locator('input[type=file]').set_input_files(dict(name='demo.mp4',mimeType='video/mp4',buffer=b'dummy'))
    click(panel.locator('input[type=checkbox]').first)
    click(consent)
    assert not uploads
    click(button('Upload to Upmeet','Transférer à Upmeet'))
    expect(apply).to_be_visible()
    assert uploads==['PUT']
    check()
    click(button('Disconnect','Déconnecter'))
    expect(key).to_have_value('')
    expect(draft).to_have_value(body)
    key.fill(token)
    click(button('Connect','Connecter'))
    expect(loc('.up-list')).to_be_visible()
    count=len(calls)
    p.reload()
    expect(key).to_have_value('')
    expect(draft).to_have_value('')
    assert count==len(calls) and not errors,errors
    print('PASS',w,fr,'connect, consent, create, stop, recap, transcript, upload, privacy')
    p.close()


with sync_playwright() as pw:
    browser=pw.webkit.launch(executable_path=pw.webkit.executable_path) if os.getenv('AS_WEBKIT') else pw.chromium.launch(
        executable_path=os.getenv('CHROME_BIN'),args=['--no-sandbox'])
    for args in [(1440,960,False),(820,1180,True),(390,844,False)]:run(browser,*args)
    browser.close()
