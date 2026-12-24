import { WindReading } from './WindReading';
import { useState, type ReactNode } from 'react';
import { aidNames, arrivalWinds, fieldRows, rvrReading, trueWind, type FieldReport, type FieldWind } from '../../shared/airfield';
import { rvrFtToM } from '../../shared/rvr';
import { getAirport } from '../airports';
import { windShort } from '../decode';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { usePersist, type Lang } from '../store';
import { Icon, useFmt } from '../ui';
import { AeroViewLink } from './AtisSources';
import { useField } from './FieldData';
import { FieldEntry } from './FieldEntry';
import './field.css';

type Row = ReturnType<typeof fieldRows>[number];

function sample(icao:string, runways:string[]):FieldReport {
  const now = Date.now();
  const observedAt = new Date(now-120_000).toISOString();
  return {
    icao,
    rvr:runways.map((runway,i)=>({ runway, observedAt, ft:i===0 ? ['2400','1800','>6000'] : i===1 ? ['>6000',null,null] : ['>6000','>6000',null] })),
    winds:runways.map((runway,i)=>({ station:'SIM '+(i%2+1), runways:[runway], observedAt:new Date(now-60_000).toISOString(),
      reference:'M', from:i%2?220:210, speedKt:i%2?10:14, gustKt:i%2?null:22 })),
    aids:runways.map((runway,i)=>({ runway, observedAt, status:{ LOC:'operational', GP:i===1?'notInUse':'operational', DME:i===0?'unknown':'notApplicable' } })),
  };
}
function formatWind(w:FieldWind,icao:string,magnetic:boolean,lang:Lang) {
  return <WindReading wind={{ speed:w.speedKt, gust:w.gustKt }} text={fieldText(w,icao,magnetic,lang)} lang={lang} />;
}
function fieldText(w:FieldWind,icao:string,magnetic:boolean,lang:Lang) {
  if (magnetic && w.reference==='M' && typeof w.from==='number' && w.speedKt>0)
    return String(w.from).padStart(3,'0')+'°M '+w.speedKt+' kt'+(w.gustKt?' G'+w.gustKt:'');
  const ap=getAirport(icao);
  const wind=trueWind(w,ap?.magVar ?? null);
  if (wind) return windShort(wind,ap,magnetic && !!ap,lang);
  return String(w.from).padStart(3,'0')+'°'+(w.reference==='unknown'?'':w.reference)+' '+w.speedKt+' kt'+(w.gustKt?' G'+w.gustKt:'');
}

// Only automatic observations can appear on a Weather card. Manual entries and
// demonstrations remain inside their labelled airport panel.
export function CurrentWind({v,children}:{v:AirportView; children:ReactNode}) {
  const field=useField(v.icao,v.arr,v.dep,null,true);
  const {magnetic,lang}=usePersist(s=>s.prefs);
  const f=useFmt();
  const metar=v.metar?.wind && !v.metar.wind.missing ? v.metar : null;
  // Without a current arrival configuration, list station observations by name.
  // Never turn departure-only ends or stale assignments into inferred arrivals.
  const byArrival=!!v.atis && !v.atisStale && v.arr.length>0;
  const groups=field?.mode==='feed'
    ? arrivalWinds(byArrival ? v.arr : field.runways,field.rows,v.ap?.magVar ?? null,field.aeroView ? null : metar?.time ?? null)
      .filter(g=>byArrival || g.wind)
    : [];
  if (!groups.some(g=>g.wind)) {
    if (!field || !metar) return <>{children}</>;
    return <span className="af-cardwind" data-wind-source="metar">{children}<small>METAR</small></span>;
  }
  return <span className="af-cardwinds" data-current-wind={v.icao}>
    {groups.map(({wind,runways})=>{
      const src=wind ? 'sensor' : metar ? 'metar' : 'missing';
      const at=wind?.observedAt ?? metar?.time;
      return <span className="af-cardwind" data-wind-source={src} key={runways.join('/')}>
        <span className="af-ends">{byArrival ? runways.join(' / ') : wind?.station}</span>
        {wind ? formatWind(wind,v.icao,magnetic,lang) : metar ? children : '—'}
        {at && <small>{wind ? (byArrival ? 'AeroView · '+wind.station : 'AeroView') : 'METAR'} · {f.timeZ(at,v.tz)}</small>}
      </span>;
    })}
  </span>;
}

function Reading({end,value}:{end:string;value:string|null}) {
  const metric=usePersist(s=>s.prefs.rvrMetres);
  const reading=rvrReading(end,value);
  if (!reading) return <span className="muted">—</span>;
  const mod=reading.minMod==='P'?'>':reading.minMod==='M'?'<':'';
  return <span className={'af-digit '+reading.band}>{mod}{reading.min}
    {metric && <small>{mod}{rvrFtToM(reading.min)} m</small>}
  </span>;
}

function FieldRow({row,v,icao,example,aeroView,weather}:{row:Row;v?:AirportView;icao:string;example:boolean;aeroView:boolean;weather:boolean}) {
  const f=useFmt(),t=useT();
  const {lang,magnetic}=usePersist(s=>s.prefs);
  const tz=v?.tz ?? getAirport(icao)?.tz ?? 'UTC';
  const stamp=(time:string)=><time dateTime={time}>{f.timeZ(time,tz)}</time>;
  const metar=example || !v?.metar || v.metarStale ? null : v.metar;
  const fallback=metar?.wind && !metar.wind.missing ? metar.wind : null;
  const {runway,rvr,wind,aids}=row;
  const windData=wind && ((weather && aeroView) || !metar || !fallback || Date.parse(wind.observedAt)>=Date.parse(metar.time)) ? wind : null;
  const peaks=windData?.peaks?.[runway];
  const component=(kt:number|null|undefined)=>kt==null ? '—' : kt+' kt';
  return <div className={'af-row'+(row.selected?' af-selected':'')} data-end={runway}>
    <div className="af-id"><b>{runway}</b>
      {(row.arrival||row.departure) && <span>{[row.arrival && 'ARR',row.departure && (lang==='fr'?'DÉP':'DEP')].filter(Boolean).join(' · ')}</span>}
    </div>
    <div className="af-rvr">
      <div className="af-label">RVR · {t('field.ft')}</div>
      <div className="af-channels">
        {['A','B','C'].map((n,i)=><div key={n}><small>{n}</small><Reading end={runway} value={rvr?.ft[i] ?? null}/></div>)}
      </div>
      {rvr ? stamp(rvr.observedAt) : row.rvrOld && <small className="src-warn">{t('field.old')}</small>}
    </div>
    <div className="af-windgroup">
      <div className="af-wind">
        <div className="af-label">{t('field.wind')}</div>
        <strong>{windData ? formatWind(windData,icao,magnetic,lang) : <WindReading wind={fallback} text={windShort(fallback,v?.ap ?? null,magnetic,lang)} lang={lang} />}</strong>
        {windData ? <small>{windData.station} · {stamp(windData.observedAt)}</small> :
          fallback && metar ? <small>METAR · {stamp(metar.time)}</small> : null}
        {windData?.reference==='unknown' && <small className="src-warn">{t('field.unknownRef')}</small>}
        {row.windOld && <small className="src-warn">{t('field.windOld')}</small>}
      </div>
      {aeroView && <div className="af-peaks">
        <div><span>{t('field.peakCross')}</span> <strong>{component(peaks?.crossKt)}</strong></div>
        <div><span>{t('field.peakTail')}</span> <strong>{component(peaks?.tailKt)}</strong></div>
      </div>}
    </div>
    <div className="af-aids">
      <div className="af-label">NAVAID</div>
      {aidNames.map(n=><span key={n} data-aid={n} data-state={aids?.status[n] ?? 'absent'}>
        <b>{n}</b> {aids?.status[n] ? t(`field.${aids.status[n]}`) : '—'}
      </span>)}
      {aids ? stamp(aids.observedAt) : row.aidsOld && <small className="src-warn">{t('field.old')}</small>}
    </div>
  </div>;
}

// One visible line per active end, even when the details are closed. If no
// current configuration is available, group identical observations by runway name.
function RunwayRvr({rows,tz,configured,other=false}:{rows:Row[];tz:string;configured:boolean;other?:boolean}) {
  const t=useT(), f=useFmt();
  const groups=new Map<string,Row[]>();
  const times=new Set<string>();
  for (const row of rows) {
    const key=configured ? row.runway : JSON.stringify([row.rvr?.ft,row.rvr?.observedAt,row.rvrOld]);
    const group=groups.get(key) ?? [];
    group.push(row);
    groups.set(key,group);
    if (row.rvr) times.add(row.rvr.observedAt);
  }
  return <span className="af-brief" data-rvr-summary={other ? undefined : ''} data-rvr-other={other ? '' : undefined}>
    <span className="af-brief-label">{other ? t('field.otherRvr') : 'RVR'} · {t('field.ft')}
      {times.size===1 && <time>{f.timeZ([...times][0],tz)}</time>}
      {!configured && <small>{t('field.ends')}</small>}
    </span>
    {times.size===0 ? <span className="muted">{configured && rows.map(r=>r.runway).join(' / ')+' · '}{t(rows.some(r=>r.rvrOld)?'field.old':'field.noRvr')}</span> :
      <span className="af-brief-values">{[...groups].map(([key,ends])=>{
        const r=ends[0].rvr;
        return <span className="af-brief-group" key={key}>
          <b>{ends.map(row=>row.runway).join(' / ')}</b>
          {r ? <span className="af-positions">
            {['A','B','C'].map((label,i)=><span key={label}><small>{label}</small>
              <Reading end={r.runway} value={r.ft[i]}/></span>)}
          </span> : <span className="muted">{t(ends[0].rvrOld?'field.old':'field.noRvr')}</span>}
          {r && times.size>1 && <time>{f.timeZ(r.observedAt,tz)}</time>}
        </span>;
      })}</span>}
  </span>;
}

type FieldProps={icao:string;v?:AirportView;runwayCard?:boolean;weather?:boolean};
export function FieldPanel(props:FieldProps) {
  return <AirportPanel key={props.icao} {...props}/>;
}
function AirportPanel({icao,v,runwayCard,weather=false}:FieldProps) {
  const [example,setExample]=useState<FieldReport|null>(null);
  const [all,setAll]=useState(false);
  const [editing,setEditing]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const t=useT(),f=useFmt();
  const {lang,magnetic}=usePersist(s=>s.prefs);
  const field=useField(icao,v?.atisStale ? [] : v?.arr ?? [],v?.atisStale ? [] : v?.dep ?? [],example);
  if (!field || !field.runways.length) return null;
  const {mode,rows,local,setLocal,report}=field;
  const aeroView=mode==='feed' && field.aeroView;
  const brief=runwayCard && aeroView;
  const selected=rows.filter(r=>r.selected);
  const primary=selected.length?selected:rows;
  // Never assign an out-of-configuration measurement to an active end without RVR.
  const others=brief && selected.length && !selected.some(r=>r.rvr)
    ? rows.filter(r=>!r.selected && r.rvr) : [];
  const shown=all ? rows : primary;
  const available=rows.some(r=>r.rvr?.ft.some(Boolean) || r.wind || (r.aids && Object.keys(r.aids.status).length));
  const timedOut=rows.some(r=>r.rvrOld || r.windOld || r.aidsOld);
  const end=primary[0];
  const data=!!report && available;
  const current=!!v?.metar && !v.metarStale;
  const tz=v?.tz ?? getAirport(icao)?.tz ?? 'UTC';
  const preferred=end.wind && ((weather && aeroView) || !current || !v?.metar?.wind || v.metar.wind.missing || Date.parse(end.wind.observedAt)>=Date.parse(v.metar.time));
  const single=selected.length>0 && !v?.atisStale;
  const note=mode==='feed' && !data ? (timedOut ? 'old' : 'emptyFeed') : mode;
  const blocked=mode==='example' || mode==='local';
  const clear=()=>{setExample(null);setEditing(false);if (!example) setLocal(icao,null);};
  return <div className={'af-panel af-'+mode} data-airfield={icao} data-mode={mode}>
    <button type="button" className="af-summary" aria-expanded={expanded} onClick={()=>{if (expanded) setExample(null);setExpanded(!expanded);}}>
      <span className="af-title"><Icon.chevron/> RVR · {t('field.wind')} · NAVAID</span>
      <span className="af-right">
        {data && single && !example && (preferred || (!brief && (end.rvr || end.aids))) && <span className="af-readback"><b>{end.runway}</b>
          {!brief && end.rvr && <span>RVR {end.rvr.ft.map(x=>x ?? '—').join(' / ')} {t('field.ft')} · {f.timeZ(end.rvr.observedAt,tz)}</span>}
          {preferred && end.wind && <span> {formatWind(end.wind,icao,magnetic,lang)} · {end.wind.station} · {f.timeZ(end.wind.observedAt,tz)}</span>}
          {selected.length>1 && <small>+{selected.length-1}</small>}
        </span>}
        <span className={'af-state'+(blocked||note==='failed'||note==='old'?' af-caution':'')}>{t(`field.${note}`)}</span>
      </span>
      {brief && !expanded && <RunwayRvr rows={primary} configured={single} tz={tz}/>}
      {!expanded && others.length>0 && <RunwayRvr rows={others} configured other tz={tz}/>}
    </button>
    {expanded && <div className="af-content">
      <div className="af-line">
        <b>{icao} · {single && !all ? t('field.config') : t('field.ends')}</b>
        {single && selected.length<rows.length && <button type="button" className="btn btn-sm" data-all-ends aria-pressed={all} onClick={()=>setAll(!all)}>
          {all ? t('field.focus') : t('field.all',{n:rows.length})}</button>}
        <AeroViewLink icao={icao}/>
      </div>
      {v?.atisStale && (v.arr.length>0 || v.dep.length>0) && <p className="src-warn">{t('field.staleAtis')}</p>}
      {blocked && <div className="af-alert">{t(example?'field.exampleInfo':'field.localInfo')}</div>}
      {timedOut && <p className="src-warn">{t('field.expiry')}</p>}
      {!report && <p className="small muted">{t(mode==='failed'?'field.failInfo':mode==='offline'?'field.offlineInfo':'field.loading')}</p>}
      {report && <div className={aeroView ? "af-rows af-stations" : "af-rows"}>
        {shown.map(row=><FieldRow key={row.runway} row={row} v={v} icao={icao} example={!!example} aeroView={aeroView} weather={weather}/>)}
      </div>}
      {!example && current && v?.metar && <div className="af-metar">
        <b>METAR · {f.timeZ(v.metar.time,tz)}</b>
        <span><WindReading wind={v.metar.wind} text={windShort(v.metar.wind,v.ap,magnetic,lang)} lang={lang} /></span>
        <span>RVR · {v.metar.rvr.join(' ') || t('field.noRvr')}</span>
      </div>}
      {report && <p className="small muted">{t(aeroView?'field.runwayInfo':'field.interpret')}</p>}
      <div className="af-line af-tools">
        {!editing && !example && (!field.remote || field.aeroView) && <button type="button" className="btn btn-sm" data-field-entry onClick={()=>setEditing(true)}>{t('field.manual')}</button>}
        {!editing && !blocked && (!field.remote || field.aeroView) && <button type="button" className="btn btn-sm" data-field-example onClick={()=>setExample(sample(icao,rows.map(r=>r.runway)))}>{t('field.try')}</button>}
        {!editing && blocked && <button type="button" className="btn btn-sm" data-field-clear onClick={clear}>{t(example?'field.exit':'field.clear')}</button>}
        {!editing && !blocked && mode!=='offline' && <button type="button" className="btn btn-sm btn-quiet" onClick={()=>window.dispatchEvent(new Event('vigie-refresh-field'))}><Icon.refresh/>{t('field.refresh')}</button>}
      </div>
      {editing && <FieldEntry icao={icao} runways={rows.map(r=>r.runway)} current={local}
        onChange={r=>{setLocal(icao,r);setEditing(false);setAll(true);}} close={()=>setEditing(false)}/>}
      <div className="af-foot">{t('field.notice')}</div>
    </div>}
  </div>;
}
