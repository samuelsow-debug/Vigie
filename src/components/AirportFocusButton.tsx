import { useT } from '../i18n';
import { useLive } from '../store';
import { Icon } from '../ui';

// Open above the existing workspace, including an already full-screen panel.
// The dialog fills the viewport even on devices without the Fullscreen API.
async function openAirport(icao: string) {
  const root = document.documentElement;
  let ownsScreen = false;
  if (!document.fullscreenElement && document.fullscreenEnabled && root.requestFullscreen) {
    try {
      await root.requestFullscreen();
      ownsScreen = document.fullscreenElement === root;
    } catch { /* Embedded browsers can deny native full screen. */ }
  }
  const { ui, setUi } = useLive.getState();
  if (!ui.authRequired) setUi({ airportFocus: icao });
  if (!ownsScreen) return;
  const onChange = () => {
    if (!document.fullscreenElement) setUi({ airportFocus: null });
  };
  document.addEventListener('fullscreenchange', onChange);
  const release = () => {
    document.removeEventListener('fullscreenchange', onChange);
    if (document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
  };
  if (ui.authRequired) return release();
  const off = useLive.subscribe(s => {
    if (s.ui.airportFocus) return;
    off();
    release();
  });
}

export function AirportFocusButton({ icao, compact }: { icao: string; compact?: boolean }) {
  const t = useT();
  const label = t('airport.open', { a: icao });
  return <button type="button" data-airport-open={icao} aria-label={label} title={label} aria-haspopup="dialog"
    className={`airport-open ${compact ? 'icon-btn' : 'btn btn-sm'}`} onClick={() => void openAirport(icao)}>
    <Icon.expand />{!compact && <span>{t('airport.focus', { a: icao })}</span>}
  </button>;
}
