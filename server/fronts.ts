import { parseFronts } from '../shared/fronts';
import { cached, fetchUpstream, json, wrap } from './http';

export const handleFronts = wrap(async () => {
  try {
    const {value} = await cached('wpc:srp', 10*60000, async ()=>{
      const {text} = await fetchUpstream('https://www.wpc.ncep.noaa.gov/basicwx/coded_srp.txt');
      const charts = parseFronts(text);
      if (!charts.some(c=>c.at>=Date.now())) throw Error('Missing current charts');
      return charts;
    }, {staleMaxMs:0});
    return json({charts:value},{sMaxAge:300});
  } catch { return json({error:'Fronts unavailable'},{status:503}); }
});
