import { useT } from '../i18n';
import { Icon, NavIcon, Panel } from '../ui';

// These are the public airport pages supplied by the user. FlightAware hosts the flight lists.
const AIRPORTS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'] as const;

export function FlightAwareView() {
  const t = useT();
  return (
    <Panel id="flightaware" className="fa-panel" title={t('nav.flightaware')}
      sub="CYUL · CYYZ · CYYC · CYVR">
      <div className="airport-links-intro">
        <span className="airport-links-symbol" aria-hidden><NavIcon.flightaware /></span>
        <div>
          <h3>{t('fa.title')}</h3>
          <p>{t('fa.intro')}</p>
        </div>
      </div>
      <div className="airport-links-grid">
        {AIRPORTS.map(icao => (
          <article className="airport-link-card" key={icao} aria-labelledby={`fa-${icao}`} data-flightaware-airport={icao}>
            <div className="airport-link-heading">
              <span className="airport-link-code">{icao}</span>
              <span className="airport-link-provider">FlightAware</span>
            </div>
            <div className="airport-link-name">
              <h3 id={`fa-${icao}`}>{t(`latc.city.${icao}`)}</h3>
              <p>{t(`latc.airport.${icao}`)}</p>
            </div>
            <a className="btn airport-link-open" href={`https://www.flightaware.com/live/airport/${icao}`}
              target="_blank" rel="noopener noreferrer"
              aria-label={t('fa.openLabel', { ap: `${icao} · ${t(`latc.city.${icao}`)}` })}>
              <NavIcon.flightaware />{t('fa.open')}<Icon.ext />
            </a>
            <span className="small muted airport-links-new-tab">{t('fa.newTab')}</span>
          </article>
        ))}
      </div>
      <div className="airport-links-foot small muted">
        <p>{t('fa.source')}</p>
      </div>
    </Panel>
  );
}
