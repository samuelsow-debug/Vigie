import { AIRSIT_URL } from '../extLinks';
import { useT } from '../i18n';
import { Icon } from '../ui';
import './airsitWebsite.css';

export function AirSitWebsite({wide, toggle, close}:{wide:boolean; toggle:()=>void; close:()=>void}) {
  const t=useT();
  const expand=t(wide ? 'site.split' : 'site.expand');
  return (
    <section className="as-site" id="airsit-website" aria-label={t('site.source')}>
      <header>
        <strong>NC-AirSit</strong>
        <a className="btn btn-sm" href={AIRSIT_URL} target="_blank" rel="noopener noreferrer">{t('site.tab')} <Icon.ext /></a>
        <button className="icon-btn" onClick={toggle} title={expand} aria-label={expand}>{wide ? <Icon.collapse /> : <Icon.expand />}</button>
        <button className="icon-btn" onClick={close} aria-label={t('site.close')} title={t('site.close')}><Icon.x /></button>
      </header>
      <div className="as-screen">
        <iframe title={t('site.source')} src={AIRSIT_URL} referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin" allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'" />
      </div>
      <footer>{t('site.independent')} {t('site.signin')}</footer>
    </section>
  );
}
