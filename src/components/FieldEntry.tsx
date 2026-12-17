import { useState, type FormEvent } from 'react';
import { aidNames, aidStates, parseFieldReport, RVR_AGE, WIND_AGE, zuluInput, type FieldReport, type FieldWind } from '../../shared/airfield';
import { useT } from '../i18n';

export function FieldEntry({ icao, runways, current, onChange, close }: {
  icao:string; runways:string[]; current?:FieldReport | null;
  onChange:(report:FieldReport)=>void; close:()=>void;
}) {
  const t = useT();
  const [error,setError] = useState('');
  const [runway,setRunway] = useState(runways[0]);
  const r = current?.rvr.find(x=>x.runway===runway);
  const w = current?.winds.find(x=>x.runways.includes(runway));
  const aids = current?.aids.find(x=>x.runway===runway);
  const time = (s?:string) => s?.slice(11,16).replace(':','') ?? '';
  function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const val = (name:string) => String(form.get(name) ?? '').trim();
    const now = Date.now();
    const ft = ['A','B','C'].map(val);
    const status = Object.fromEntries(aidNames.filter(n=>val(n)).map(n=>[n,val(n)]));
    const hasRvr = ft.some(Boolean), hasAids = !!Object.keys(status).length;
    const hasWind = !!(val('speed') || val('gust') || val('from') || val('station') || val('windTime'));
    if (!hasRvr && !hasAids && !hasWind) return setError(t('field.empty'));
    try {
      const draft: FieldReport = { icao, rvr:(current?.rvr ?? []).filter(x=>x.runway!==runway),
        winds:(current?.winds ?? []).filter(x=>!x.runways.includes(runway)), aids:(current?.aids ?? []).filter(x=>x.runway!==runway) };
      if (hasRvr || hasAids) {
        const observedAt = zuluInput(val('time'),now,RVR_AGE);
        if (hasRvr) draft.rvr.push({runway,observedAt,ft:ft.map(n=>n||null) as FieldReport['rvr'][number]['ft']});
        if (hasAids) draft.aids.push({runway,observedAt,status});
      }
      if (hasWind) {
        const from = val('from').toUpperCase();
        if (!/^(?:\d{1,3}|VRB)$/.test(from) || !/^\d{1,3}$/.test(val('speed')) || !/^\d{0,3}$/.test(val('gust'))) throw Error();
        draft.winds.push({ station:val('station') || runway, runways:[runway], observedAt:zuluInput(val('windTime'),now,WIND_AGE),
          from:from==='VRB' ? 'VRB' : Number(from), reference:val('ref') as FieldWind['reference'],
          speedKt:Number(val('speed')), gustKt:val('gust') ? Number(val('gust')) : null });
      }
      onChange(parseFieldReport(draft,icao));
    } catch (err) { setError(t(err instanceof Error && err.message==='time' ? 'field.timeError' : 'field.invalid')); }
  }
  return <form onSubmit={submit} className="af-form" autoComplete="off">
    <div className="af-line"><b>{icao} · {t('field.manual')}</b>
      <select aria-label={t('field.runway')} value={runway} onChange={e=>{setRunway(e.target.value);setError('');}}>
        {runways.map(n=><option key={n}>{n}</option>)}
      </select>
    </div>
    <div className="small muted">{t('field.session')}</div>
    <div key={runway} className="af-inputs">
      <label>{t('field.rwyTime')}<input name="time" inputMode="numeric" placeholder="HHMMZ" maxLength={5} defaultValue={time(r?.observedAt ?? aids?.observedAt)} /></label>
      {['A','B','C'].map((n,i)=><label key={n}>RVR {n} · {t('field.ft')}<input name={n} maxLength={7} placeholder="—" defaultValue={r?.ft[i] ?? ''}/></label>)}
      {aidNames.map(n=><label key={n}>{n}<select name={n} defaultValue={aids?.status[n] ?? ''}>
        <option value="">—</option>
        {aidStates.map(s=><option key={s} value={s}>{t(`field.${s}`)}</option>)}
      </select></label>)}
      <div className="af-full">{t('field.wind')}</div>
      <label>{t('field.windTime')}<input name="windTime" inputMode="numeric" placeholder="HHMMZ" maxLength={5} defaultValue={time(w?.observedAt)}/></label>
      <label>{t('field.station')}<input name="station" maxLength={38} placeholder={runway} defaultValue={w?.station}/></label>
      <label>{t('field.from')}<input name="from" placeholder="DDD / VRB" maxLength={3} defaultValue={w?.from}/></label>
      <label>{t('field.reference')}<select name="ref" defaultValue={w?.reference ?? 'unknown'}>
        <option value="unknown">{t('field.unknown')}</option><option value="T">{t('field.true')}</option><option value="M">{t('field.mag')}</option>
      </select></label>
      <label>{t('field.speed')} · kt<input name="speed" inputMode="numeric" maxLength={3} defaultValue={w?.speedKt}/></label>
      <label>{t('field.gust')} · kt<input name="gust" inputMode="numeric" maxLength={3} defaultValue={w?.gustKt ?? ''}/></label>
    </div>
    {error && <p className="src-warn" role="alert">{error}</p>}
    <div className="af-line">
      <button className="btn btn-sm primary" type="submit">{t('field.apply')}</button>
      <button className="btn btn-sm btn-quiet" type="button" onClick={close}>{t('field.cancel')}</button>
    </div>
  </form>;
}
