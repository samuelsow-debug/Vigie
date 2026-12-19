import { describe, expect, it } from 'vitest';
import { adsbExchangeUrl, FLTPLAN_URL, fr24Url, skyVectorUrl, skyVectorZoom, wrapLon } from '../src/extLinks';

describe('outside viewers', () => {
  it('SkyVector: World Hi = chart 304, World Lo = 302, centre and zoom from the map', () => {
    expect(skyVectorUrl(45.4706, -73.7408, 7, 'hi')).toBe('https://skyvector.com/?ll=45.4706,-73.7408&chart=304&zoom=7');
    expect(skyVectorUrl(45.4706, -73.7408, 7, 'lo')).toBe('https://skyvector.com/?ll=45.4706,-73.7408&chart=302&zoom=7');
  });
  it('SkyVector zoom runs opposite to the web map and stays within 1–14', () => {
    expect(skyVectorZoom(10)).toBe(1);
    expect(skyVectorZoom(9)).toBe(3);
    expect(skyVectorZoom(4)).toBe(13);
    expect(skyVectorZoom(3)).toBe(14);
    expect(skyVectorZoom(12)).toBe(1);
  });
  it('Flightradar24 takes /lat,lon/zoom', () => {
    expect(fr24Url(45.4706, -73.7408, 7)).toBe('https://www.flightradar24.com/45.47,-73.74/7');
    expect(fr24Url(52, -92, 1)).toBe('https://www.flightradar24.com/52,-92/3');
  });
  it('longitudes past the antimeridian are folded back', () => {
    expect(wrapLon(-200)).toBe(160);
    expect(wrapLon(190)).toBe(-170);
    expect(skyVectorUrl(50, 300, 5, 'hi')).toContain('ll=50,-60&');
  });
  it('opens the current map area or a single validated ICAO address on ADS-B Exchange', () => {
    expect(adsbExchangeUrl(45.47001, 286.26, 9)).toBe('https://globe.adsbexchange.com/?lat=45.47&lon=-73.74&zoom=9');
    expect(adsbExchangeUrl(45, -73, 8, '00ABcd')).toBe('https://globe.adsbexchange.com/?icao=00abcd');
    for (const id of ['~abc123', 'abc123&mil', '']) {
      expect(adsbExchangeUrl(45, -73, 22, id)).toBe('https://globe.adsbexchange.com/?lat=45&lon=-73&zoom=20');
    }
  });
  it('FltPlan opens the site (no position link is published)', () => {
    expect(FLTPLAN_URL).toBe('https://www.fltplan.com/');
  });
});
