import { AirportFocusButton } from '../components/AirportFocusButton';
import { airportTz } from '../airports';
import { useT } from '../i18n';
import { useShift } from '../shift/Provider';
import { HUBS, useLive, usePersist } from '../store';
import { CatBadge, Icon, NavIcon, Panel, useFmt } from '../ui';
import './trafficUx.css';

// Only links to the airport pages. The providers handle channel selection, playback and arrivals.
// Airport context comes from Vigie, independent of the external pages. No new feed requests.
export function HubLinks({ provider }: { provider: 'liveatc' | 'flightaware' }) {
  const t = useT();
  const { now, sites, l } = useShift();
  const f = useFmt();
  const selected = usePersist(s => s.prefs.selected);
  const radio = provider === 'liveatc';
  const Glyph = NavIcon[provider];
  const title = t(`nav.${provider}`);
  const open = (icao: string, view: 'map' | 'overview') => {
    const { setLayerPrefs, patchPrefs } = usePersist.getState();
    const site = sites.find(s => s.v.icao === icao);
    if (!site) return;
    if (view === 'map' && site.v.ap) {
      const { lat, lon } = site.v.ap;
      setLayerPrefs({ view: { lat, lon, zoom: 9 } });
    }
    useLive.getState().setUi({ overviewAirport: view === 'overview' ? icao : null, focusAirport: null });
    patchPrefs({ selected: icao, view });
  };
  return (
    <Panel id={provider} className={radio ? 'latc-panel' : 'fa-panel'} title={title}
      sub={radio ? t('latc.instructions') : t('fa.intro')}>
      <div className="airport-links-grid hub-links">
        {HUBS.map(icao => {
          const site = sites.find(s => s.v.icao === icao);
          const v = site?.v;
          const valid = v?.atis && !site?.old.includes('ATIS') && !v.unknownRunways.length;
          const current = v?.metar && !site?.old.includes('METAR') ? v.metar.cat : null;
          const prefix = radio ? 'latc' : 'fa';
          const city = t(`latc.city.${icao}`);
          const local = new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', timeZone: airportTz(icao), hourCycle: 'h23'}).format(now);
          return (
            <article className={'airport-link-card' + (selected === icao && site ? ' hub-selected' : '')}
              key={icao} aria-labelledby={prefix + '-' + icao} data-liveatc-airport={radio ? icao : undefined} data-flightaware-airport={radio ? undefined : icao}>
              <div className="airport-link-heading">
                <h3 id={prefix + '-' + icao}><span className="airport-link-code">{icao}</span> {city}</h3>
                <span className="hub-local">{local} {t('time.local')}</span>
              </div>
              <div className="airport-link-name">{t(`latc.airport.${icao}`)}</div>
              <div className="hub-brief">
                <div className="hub-at">
                  <span>Vigie · {valid
                    ? ['ATIS', v.atis?.letter, v.atis?.broadcastTime && f.timeZ(v.atis.broadcastTime, v.tz)].filter(Boolean).join(' ')
                    : !v ? l('Not monitored', 'Hors suivi') : site?.pending ? t('loading') : site?.old.includes('ATIS') ? l('Stale ATIS', 'ATIS périmé') : l('Check ATIS', 'Vérifier l’ATIS')}</span>
                  {current && <CatBadge cat={current.cat} partial={current.partial} small />}
                </div>
                <div className="hub-runways">
                  <span>ARR <b>{valid && v.arr.length ? v.arr.join(' · ') : '—'}</b> {valid && v.atis?.arrInferred && <small>{t('ov.inferred')}</small>}</span>
                  <span>DEP <b>{valid && v.dep.length ? v.dep.join(' · ') : '—'}</b></span>
                </div>
              </div>
              <div className="hub-open">
                <a className="btn airport-link-open" href={radio ? 'https://www.liveatc.net/search/?icao=' + icao : 'https://www.flightaware.com/live/airport/' + icao}
                  target="_blank" rel="noopener noreferrer"
                  aria-label={radio ? [icao, t('latc.listen'), t('latc.newTab')].join(' — ') : t('fa.openLabel', { ap: icao + ' · ' + city })}>
                  <Glyph />{t(radio ? 'latc.listen' : 'fa.open')}<Icon.ext />
                </a>
                {site && <>
                  <AirportFocusButton icao={icao} compact />
                  <button type="button" className="btn" aria-label={icao + ' · ' + l('Details', 'Détails')} onClick={() => open(icao, 'overview')}>
                    <Icon.info />{l('Details', 'Détails')}
                  </button>
                  {v?.ap && <button type="button" className="btn" aria-label={icao + ' · ' + t('nav.map')} onClick={() => open(icao, 'map')}>
                    <NavIcon.map />{t('nav.map')}
                  </button>}
                </>}
              </div>
            </article>
          );
        })}
      </div>
      <div className="airport-links-foot small muted">
        <p>{radio ? t('latc.availability') : t('fa.source')}</p>
        {radio && <p>{t('latc.usage')}{' '}<a href="https://www.liveatc.net/legal/" target="_blank" rel="noopener noreferrer">{t('latc.terms')}<Icon.ext /></a></p>}
      </div>
    </Panel>
  );
}

export function LiveAtcView() {
  return <HubLinks provider="liveatc" />;
}
