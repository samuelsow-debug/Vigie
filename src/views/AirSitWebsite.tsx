import { useCallback, useEffect, useRef, useState } from 'react';
import { AIRSIT_URL } from '../extLinks';
import { useT } from '../i18n';
import { Icon } from '../ui';
import { AirSitImage, type MapTarget } from './AirSitImage';
import { AirSitFrame, type FrameMode } from './AirSitFrame';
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

export function AirSitWebsite({id, wide, toggle, close, map, base, site, direct}:MapTarget & {id:string; wide:boolean; toggle:()=>void; close:()=>void; direct:boolean}) {
  const [graphics, setGraphics]=useState<string|null>(null);
  const t = useT();
  const expand = t(wide ? 'site.split' : 'site.expand');
  const [notice, setNotice] = useState<Notice>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const appleTouch=/iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints>0);
  const supported = !appleTouch && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  // On iPad the map button is an explicit visit. Deep links and layer status
  // still open the options only. Display capture always requires a user action.
  const [view, setView] = useState<View>(direct && !supported ? 'website':'start');
  const [mode,change]=useState<FrameMode>(direct && !supported ? 'setup':'browse');
  const framed=view==='website' && mode!=='browse';
  const openFrame=(next:FrameMode)=>{
    if(wide && next!=='browse') toggle();
    setNotice(null); change(next); setView('website');
  };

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
    <section className="as-site" id={id} aria-label={t('site.source')}>
      <header>
        <strong>NC-AirSit</strong>
        {view === 'tab' ? <button className="btn btn-sm as-stop" onClick={() => reset()}>{t('site.stop')}</button>
          : view === 'website' && <button className="btn btn-sm" onClick={() => reset()}>{t('site.options')}</button>}
        {view==='website' && !framed && <button className="btn btn-sm as-select as-frame-open" onClick={()=>openFrame('setup')}>{t('frame.open')}</button>}
        {!framed && <button className="icon-btn" onClick={toggle} title={expand} aria-label={expand}>{wide ? <Icon.collapse /> : <Icon.expand />}</button>}
        <button className="icon-btn" onClick={() => { release(); close(); }} aria-label={t('site.close')} title={t('site.close')}><Icon.x /></button>
      </header>
      {view === 'website' ? <AirSitFrame site={site} map={map} base={base} mode={mode} change={change} link={tab}/> : view === 'tab' ? <>
        <AirSitImage video={video} map={map} base={base} site={site} paused={notice==='paused'}
          onError={()=>reset('error')} split={()=>{if (wide) toggle();}}/>
      </> : (
        <div className="as-start">
          <div className={'as-intro'+(supported?' as-desktop':'')}>
            <div className="as-site-origin">spaces.navcanada.ca</div>
            <h3>{t('image.title')}</h3>
            {notice && <p className="as-feedback" role="status">{t(`site.${notice}`)}</p>}
            {supported && <div className="as-frame-start as-detect">
              <b>{site} · {t('frame.desktop')}</b>
              <p>{t('image.subtitle')}</p>
              <p>{t('site.steps')}</p>
              <div className="as-choices">
                {tab}
                <button type="button" className="btn btn-sm as-select" disabled={view === 'choosing'} onClick={choose}>
                  {t(view === 'choosing' ? 'site.choosing' : 'site.choose')}
                </button>
              </div>
              <p className="as-local">{t('site.private')}</p>
            </div>}
            <div className="as-frame-start">
              <b>{t('frame.heading',{site})}</b>
              <p>{t('frame.help')}</p>
              <button type="button" className="btn btn-sm as-no-share" disabled={view==='choosing'} onClick={()=>openFrame('setup')}>{t('frame.open')}</button>
            </div>
            <div className="as-choices">
              <button type="button" className="btn btn-sm" disabled={view === 'choosing'}
                onClick={() => openFrame('browse')}>{t('site.embed')}</button>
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
