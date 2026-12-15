import { useT } from '../i18n';
import { Icon, NavIcon, Panel } from '../ui';

// Open the airport pages supplied by the user. LiveATC manages feed selection and playback.
// Its terms require consultation before using streams in third-party products or linking raw audio.
const AIRPORTS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'] as const;

export function LiveAtcView() {
  const t = useT();
  return (
    <Panel id="liveatc" className="latc-panel" title={t('nav.liveatc')}
      sub="CYUL · CYYZ · CYYC · CYVR">
      <div className="airport-links-intro">
        <span className="airport-links-symbol" aria-hidden><NavIcon.liveatc /></span>
        <div>
          <h3>{t('latc.heading')}</h3>
          <p>{t('latc.instructions')}</p>
        </div>
      </div>
      <div className="airport-links-grid">
        {AIRPORTS.map(icao => (
          <article className="airport-link-card" key={icao} aria-labelledby={`latc-${icao}`} data-liveatc-airport={icao}>
            <div className="airport-link-heading">
              <span className="airport-link-code">{icao}</span>
              <span className="airport-link-provider">LiveATC.net</span>
            </div>
            <div className="airport-link-name">
              <h3 id={`latc-${icao}`}>{t(`latc.city.${icao}`)}</h3>
              <p>{t(`latc.airport.${icao}`)}</p>
            </div>
            <a className="btn airport-link-open" href={`https://www.liveatc.net/search/?icao=${icao}`}
              target="_blank" rel="noopener noreferrer"
              aria-label={`${icao} — ${t('latc.listen')} — ${t('latc.newTab')}`}>
              <NavIcon.liveatc />{t('latc.listen')}<Icon.ext />
            </a>
            <span className="small muted airport-links-new-tab">{t('latc.newTab')}</span>
          </article>
        ))}
      </div>
      <div className="airport-links-foot small muted">
        <p>{t('latc.availability')}</p>
        <p>{t('latc.usage')}{' '}<a href="https://www.liveatc.net/legal/" target="_blank" rel="noopener noreferrer">{t('latc.terms')}<Icon.ext /></a></p>
      </div>
    </Panel>
  );
}
