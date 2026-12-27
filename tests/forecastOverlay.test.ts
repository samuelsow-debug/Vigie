import { expect, it } from 'vitest';
import { gridImage } from '../shared/forecastOverlay';
import { hour } from '../shared/modelForecast';

const run = Date.parse('2026-12-26T18:00Z');
it('selects the same GFS cycle and valid time through the last frame across New Year',()=>{
  const url = new URL(gridImage('gfs',run,run+384*hour,'-9000000,5200000,-7400000,6100000',626,366));
  expect(url.pathname).toBe('/thredds/wms/grib/NCEP/GFS/Global_0p25deg/GFS_Global_0p25deg_20261226_1800.grib2');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    time:'2027-01-11T18:00:00.000Z',layers:'Precipitation_rate_surface',crs:'EPSG:3857',
    bbox:'-9000000,5200000,-7400000,6100000',belowmincolor:'transparent',
  });
  expect(url.searchParams.get('colorscalerange')!.split(',').map(x=>Number(x)*3600)).toEqual([1/16,16]);
});
it('requests HRRR hourly totals in mm at the advertised end time',()=>{
  const url = new URL(gridImage('hrrr',run,run+hour,'1,2,3,4',320,320));
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    time:'2026-12-26T19:00:00.000Z',layers:'Total_precipitation_surface_1_Hour_Accumulation',
    colorscalerange:'0.0625,16',
  });
});
