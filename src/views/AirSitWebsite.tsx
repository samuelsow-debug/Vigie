import { useCallback, useEffect, useRef, useState } from 'react';
import { AIRSIT_URL } from '../extLinks';
import { useT } from '../i18n';
import { Icon } from '../ui';
import { AirSitImage, type MapTarget } from './AirSitImage';
import './airsitWebsite.css';

// These are browser picker preferences. Check the actual surface before attaching it to a video.
const picker = {
  video: { displaySurface: 'browser', frameRate: { ideal: 10, max: 15 } },
  audio: false, monitorTypeSurfaces: 'exclude', surfaceSwitching: 'exclude',
  selfBrowserSurface: 'exclude', systemAudio: 'exclude', preferCurrentTab: false,
} as const;
const stop = (stream: MediaStream | null) => stream?.getTracks().forEach(track => track.stop());

type View = 'start' | 'website' | 'choosing' | 'tab';
type Notice = 'cancel' | 'ended' | 'wrong' | 'error' | 'paused' | null;

function checkGraphics() {
  try {
    const canvas=document.createElement('canvas');
    const gl=canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return 'none';
    const version=gl.getParameter(gl.VERSION).includes('2.0') ? '2' : '1';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return version;
  } catch { return 'none'; }
}

export function AirSitWebsite({wide, toggle, close, map, base, site}:MapTarget & {wide:boolean; toggle:()=>void; close:()=>void}) {
  const [graphics, setGraphics]=useState<string|null>(null);
  const t = useT();
  const expand = t(wide ? 'site.split' : 'site.expand');
  const [view, setView] = useState<View>('start');
  const [notice, setNotice] = useState<Notice>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const supported = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  const release = useCallback(() => {
    generation.current++;
    stop(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);
  const reset = useCallback((reason: Notice = null) => {
    release();
    setNotice(reason);
    setView('start');
  }, [release]);

  useEffect(() => {
    const exit = () => reset();
    window.addEventListener('pagehide', exit);
    return () => {
      window.removeEventListener('pagehide', exit);
      release();
    };
  }, [release, reset]);

  const choose = async () => {
    if (!supported || view === 'choosing') return;
    release();
    const id = generation.current;
    setView('choosing');
    setNotice(null);
    try {
      const source = await navigator.mediaDevices.getDisplayMedia(picker);
      if (id !== generation.current) { stop(source); return; }
      stream.current = source;
      const [track] = source.getVideoTracks();
      if (source.getTracks().length !== 1 || track?.getSettings().displaySurface !== 'browser') {
        reset('wrong');
        return;
      }
      if (track.readyState !== 'live') { reset('ended'); return; }
      track.onended = () => { if (id === generation.current) reset('ended'); };
      track.onmute = () => { if (id === generation.current) setNotice('paused'); };
      track.onunmute = () => { if (id === generation.current) setNotice(null); };
      setNotice(track.muted ? 'paused' : null);
      setView('tab');
    } catch (e) {
      if (id === generation.current) reset(e instanceof DOMException && ['NotAllowedError','AbortError'].includes(e.name) ? 'cancel' : 'error');
    }
  };

  useEffect(() => {
    const player = video.current;
    if (view !== 'tab' || !player || !stream.current) return;
    const id = generation.current;
    player.srcObject = stream.current;
    void player.play().catch(() => { if (id === generation.current) reset('error'); });
    return () => { player.srcObject = null; };
  }, [view, reset]);

  const tab = <a className="btn btn-sm" href={AIRSIT_URL} target="_blank" rel="noopener noreferrer">
    {t('site.tab')} <Icon.ext />
  </a>;
  return (
    <section className="as-site" id="airsit-website" aria-label={t('site.source')}>
      <header>
        <strong>NC-AirSit</strong>
        {view === 'tab' ? <button className="btn btn-sm as-stop" onClick={() => reset()}>{t('site.stop')}</button>
          : view === 'website' && <button className="btn btn-sm" onClick={() => reset()}>{t('site.options')}</button>}
        <button className="icon-btn" onClick={toggle} title={expand} aria-label={expand}>{wide ? <Icon.collapse /> : <Icon.expand />}</button>
        <button className="icon-btn" onClick={() => { release(); close(); }} aria-label={t('site.close')} title={t('site.close')}><Icon.x /></button>
      </header>
      {view === 'website' ? <>
        <div className="as-screen">
          <iframe title={t('site.source')} src={AIRSIT_URL} referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-forms" allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'" />
        </div>
        <footer>{t('site.signin')} {tab}</footer>
      </> : view === 'tab' ? <>
        <AirSitImage video={video} map={map} base={base} site={site} paused={notice==='paused'}
          onError={()=>reset('error')} split={()=>{if (wide) toggle();}}/>
      </> : (
        <div className="as-start">
          <div className="as-intro">
            <div className="as-site-origin">spaces.navcanada.ca</div>
            <h3>{t(supported?'image.title':'site.heading')}</h3>
            <p>{t(supported?'image.subtitle':'site.independent')}</p>
            {notice && <p className="as-feedback" role="status">{t(`site.${notice}`)}</p>}
            {supported && <>
              <p>{t('site.steps')}</p>
              <div className="as-choices">
                {tab}
                <button type="button" className="btn btn-sm as-select" disabled={view === 'choosing'} onClick={choose}>
                  {t(view === 'choosing' ? 'site.choosing' : 'site.choose')}
                </button>
              </div>
              <p className="as-local">{t('site.private')}</p>
            </>}
            <div className="as-choices">
              <button type="button" className={'btn btn-sm' + (supported ? '' : ' as-select')} disabled={view === 'choosing'}
                onClick={() => { setView('website'); setNotice(null); }}>{t('site.embed')}</button>
              {!supported && tab}
            </div>
            <p className="as-local">{t('site.separate')}</p>
            <div>
              <button type="button" className="linkish" onClick={()=>setGraphics(checkGraphics())}>{t('image.test')}</button>
              {graphics && <p className="as-local" role="status">{t(`image.webgl${graphics}`)}</p>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
