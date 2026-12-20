import { handleSchedule } from '@vercel/schedules';
import { archiveHubs, captureRow, type Entry } from '../shared/archive';
import { buildWx, collectAtis } from './handlers';
import { readAeroAtis } from './aeroAtis';
import { aadcAirport } from './sources';
import { env } from './http';
import { saveCapture } from './archiveStore';

// Private schedule only, never an HTTP route. No client input, notes, overrides or demo feeds.
export async function captureOnce() {
  if (env('VERCEL_ENV')!=='production' || !env('VIGIE_PASSCODE')?.trim() ||
      !['vigieaero.ca','www.vigieaero.ca'].includes(env('VERCEL_PROJECT_PRODUCTION_URL')??'')) return;
  const ids=[...archiveHubs];
  const origin=new URL('https://'+env('VERCEL_PROJECT_PRODUCTION_URL'));
  const [wx,atis,demand]=await Promise.all([
    buildWx(ids).catch(()=>null),
    collectAtis(ids,origin,readAeroAtis).catch(()=>null),
    Promise.all(ids.map(async(id):Promise<Entry>=>{
      try{
        const r=await aadcAirport(id);
        return {ok:true,stale:r.stale,data:r.value,fetchedAt:new Date(r.fetchedAt).toISOString()};
      }catch{return {ok:false};}
    })),
  ]);
  const at=Date.now();
  const rows=ids.flatMap((id,i)=>{
    const row=captureRow(id,at,{...wx?.stations[id],bulletins:atis?.stations[id]?.bulletins,entry:demand[i]});
    return row?[row]:[];
  });
  if(!rows.length) throw Error('No valid observations');
  await saveCapture({source:'server',at,rows});
}
export const POST=handleSchedule(async metadata=>{
  if (!['vigie-watch', 'vigie-afternoon'].includes(metadata.name)) throw Error('Unknown snapshot schedule');
  try { await captureOnce(); }
  catch { throw Error('Scheduled snapshot failed'); }
});
