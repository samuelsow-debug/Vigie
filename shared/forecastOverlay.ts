import type { GridModel } from './modelForecast';

export const root = 'https://thredds.ucar.edu/thredds';
export const paths = { gfs:'NCEP/GFS/Global_0p25deg', rdps:'CMC/RDPS/NA_10km', rap:'NCEP/RAP/CONUS_13km', hrrr:'NCEP/HRRR/CONUS_2p5km' };
export const prefixes = { gfs:'GFS_Global_0p25deg', rdps:'CMC_RDPS_10km', rap:'RR_CONUS_13km', hrrr:'HRRR_CONUS_2p5km' };

// ncWMS x-Rainbow, eight gradient stops on a logarithmic scale from 1/16 to 16 mm/h.
export const rateColors = ['#00008f','#001bff','#00abff','#37ffc7','#c7ff37','#ffa700','#ff1700','#8c0000'];

export function gridImage(model:GridModel, run:number, at:number, bbox:string, width:number, height:number) {
  const cycle = new Date(run).toISOString().slice(0,13).replaceAll('-','').replace('T','_')+'00';
  const file = prefixes[model]+'_'+cycle+'.grib2';
  // WMS advertises HRRR at the end of the accumulation hour. Other
  // grids are instantaneous kg/m²/s, so convert the display limits.
  const hourly = model==='hrrr';
  const divisor = hourly ? 1 : 3600;
  const query = new URLSearchParams({
    service:'WMS',version:'1.3.0',request:'GetMap',crs:'EPSG:3857',
    layers:hourly?'Total_precipitation_surface_1_Hour_Accumulation':'Precipitation_rate_surface',
    time:new Date(at).toISOString(),bbox,width:String(width),height:String(height),
    format:'image/png',transparent:'true',styles:'raster/x-Rainbow',
    colorscalerange:[1/16/divisor,16/divisor].join(','),logscale:'true',
    belowmincolor:'transparent',abovemaxcolor:'extend',numcolorbands:'128',
  });
  return root+'/wms/grib/'+paths[model]+'/'+file+'?'+query;
}
