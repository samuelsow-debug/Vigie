"""Media integration test. Supply WEBINAR_MODEL as the local pinned whisper-base.en directory.
Requires ffmpeg with flite, and the built site served on localhost. No live calls or outbound requests.
"""
from pathlib import Path
from subprocess import run
import os
import tempfile
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

base='http://127.0.0.1:8787'
model=Path(os.environ['WEBINAR_MODEL']).resolve()
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    wav=Path(tmp)/'voice.wav'
    mp4=Path(tmp)/'recording.mp4'
    run(['ffmpeg','-v','error','-f','lavfi','-i',
         "flite=text='Toronto is planning a ground delay program. The runway will be closed for snow removal at eighteen hundred Zulu.':voice=slt",
         '-ar','16000',str(wav)],check=True)
    run(['ffmpeg','-v','error','-i',str(wav),'-f','lavfi','-i','color=c=black:s=160x90:r=4',
         '-shortest','-c:v','libx264','-c:a','aac',str(mp4)],check=True)
    b=pw.chromium.launch(executable_path=os.environ.get('CHROME_BIN'),args=['--no-sandbox',
        '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+str(wav)])
    p=b.new_page(viewport=dict(width=1440,height=960),permissions=['microphone'])
    errors=[]
    def route(r):
        req=r.request
        u=urlsplit(req.url)
        if req.method=='POST':errors.append('Unexpected POST '+u.path)
        if u.netloc=='huggingface.co' and '/resolve/' in u.path:
            f=(model/u.path.split('/resolve/')[1].split('/',1)[1]).resolve()
            if f.is_file() and model in f.parents:
                return r.fulfill(path=str(f),headers={'Access-Control-Allow-Origin':'*',
                    'Content-Type':'application/octet-stream' if f.suffix=='.onnx' else 'application/json'})
        if (req.url.startswith(base) and not u.path.startswith('/api/')) or req.url.startswith(('blob:','data:')):
            return r.continue_()
        r.abort()
    p.context.route('**/*',route)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.add_init_script("""localStorage.setItem('vigie.v1',JSON.stringify({version:2,state:{prefs:{demo:true,
        lang:'en',view:'shift',refreshSec:0}}}));
        navigator.mediaDevices.getDisplayMedia=async()=>{
          const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});
          window.shared=stream;
          return stream;
        }""")
    p.goto(base+'/?view=shift&brief=webinar')
    source=p.locator('#web-transcript')
    for mode in ['file','mic','tab']:
        source.fill('')
        if mode=='file':
            p.locator('input[aria-label="Recording file"]').set_input_files(str(mp4))
        else:
            p.get_by_role('button',name='Microphone' if mode=='mic' else 'Share tab audio',exact=True).click()
            p.wait_for_function("document.querySelector('.web-progress')?.textContent.includes('0:07')",timeout=20000)
            if mode=='tab':
                p.locator('.call-scopes button').first.click()
                p.locator('.web-banner').get_by_role('button',name='Stop listening').click()
                p.locator('.call-scopes button',has_text='Webinar email').click()
            else:p.get_by_role('button',name='Stop listening').click()
        p.locator('.web-progress').wait_for(state='hidden',timeout=120000)
        text=source.input_value().lower()
        assert 'toronto' in text and 'runway' in text,(text,p.locator('.webinar [role=alert]').all_inner_texts())
        if mode=='tab':assert p.evaluate("shared.getTracks().every(t=>t.readyState==='ended')")
        print('PASS',mode,'local speech, zero transmissions')
    assert not errors,errors
    b.close()
