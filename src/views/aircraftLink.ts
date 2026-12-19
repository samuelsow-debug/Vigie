import type { TrafficAc, T } from '../../shared/traffic';
import { adsbExchangeUrl } from '../extLinks';

export function aircraftLink(x: TrafficAc, zoom: number, t: T) {
  const link = document.createElement('a');
  link.className = 'btn btn-sm aircraft-link';
  link.href = adsbExchangeUrl(x.lat, x.lon, zoom, x.h);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = t('map.ext.adsbx');
  link.title = t(link.search.startsWith('?icao=') ? 'map.ext.adsbxPlane' : 'map.ext.adsbxArea');
  return link;
}
