import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { CptScan } from '../../shared/cptFields';
import type { Sheet } from '../cpt';
import { prepareScreenshot } from '../cptImage';
import { useShift } from '../shift/Provider';
import { useLive, usePersist } from '../store';
import { aiFailure, aiHeaders, aiName, useAIProvider } from '../ai';

export type ScreenshotControl = { select: (blob:Blob|null)=>void };
type Props = { ref: Ref<ScreenshotControl>; icao:string; sheet:Sheet; onUse:(s:Sheet)=>void };
const formats = ['image/png','image/jpeg','image/webp','image/heic','image/heif'];
const limit = 25*1024*1024;

export function CptScreenshot({ref,icao,sheet,onUse}:Props) {
  const {l} = useShift();
  const picker = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const [shot,setShot] = useState<{url:string;size:number}>();
  const [error,warn] = useState('');
  const [drag,setDrag] = useState(false);
  const select = useCallback((file:Blob|null)=>{
    generation.current++;
    warn('');
    if (!file) { setShot(undefined); return; }
    if (file.size > limit) return warn(l('Choose a screenshot up to 25 MB.','Choisissez une capture de 25 Mo maximum.'));
    if (!file.size || !formats.includes(file.type))
      return warn(l('Choose a PNG, JPEG or WebP screenshot.','Choisissez une capture PNG, JPEG ou WebP.'));
    setShot({url:URL.createObjectURL(file),size:file.size});
    panel.current?.scrollIntoView({block:'nearest'});
  },[l]);
  useImperativeHandle(ref,()=>({select}),[select]);
  useEffect(()=>()=>{ if (shot) URL.revokeObjectURL(shot.url); },[shot]);
  useEffect(()=>{
    const paste = (e:ClipboardEvent)=>{
      if (e.defaultPrevented || !e.clipboardData) return;
      // A background CPT panel must not intercept pastes made in a foreground dialog.
      if (panel.current?.closest('[hidden], [inert]') || (document.querySelector('dialog[open]') && !panel.current?.closest('dialog[open]'))) return;
      const image = Array.from(e.clipboardData.files).find(f=>f.type.startsWith('image/')) ??
        Array.from(e.clipboardData.items).find(i=>i.type.startsWith('image/'))?.getAsFile();
      if (image) { e.preventDefault(); select(image); }
    };
    document.addEventListener('paste',paste);
    return ()=>document.removeEventListener('paste',paste);
  },[select]);
  useEffect(()=>()=>{ generation.current++; },[]);
  async function pasteImage() {
    const id = ++generation.current;
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = formats.find(t=>item.types.includes(t));
        if (!type) continue;
        const file = await item.getType(type);
        if (id === generation.current) select(file);
        return;
      }
    } catch { /* The browser can deny clipboard access. Native paste and the picker remain available. */ }
    if (id === generation.current) warn(l('Copy an image and press Ctrl+V or ⌘V here, or choose an image from Photos or Files.',
      'Copiez une image et utilisez Ctrl+V ou ⌘V ici, ou choisissez une image dans Photos ou Fichiers.'));
  }
  return <div className={'cp-shot'+(drag?' dragging':'')} ref={panel}
    onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDrag(true);}}}
    onDragLeave={()=>setDrag(false)}
    onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();setDrag(false);select(e.dataTransfer.files[0]);}}}>
    <div className="cp-bar">
      <div className="cp-shot-heading"><b>{l('CPT screenshot','Capture CPT')}</b>
        <p className="small muted">{l('Ctrl+V / ⌘V or drop an image · Up to 25 MB','Ctrl+V / ⌘V ou déposez une image · 25 Mo max.')}</p>
      </div>
      <input type="file" hidden ref={picker} aria-label={l('Screenshot file','Fichier de capture')} accept={formats.join(',')}
        onChange={e=>{const f=e.target.files?.[0]; e.target.value=''; if(f)select(f);}}/>
      <button className="btn" onClick={pasteImage}>{l('Paste screenshot','Coller une capture')}</button>
      <button className="btn" onClick={()=>picker.current?.click()}>{l('Choose image','Choisir une image')}</button>
    </div>
    {error && <p className="src-warn" role="alert">{error}</p>}
    {shot && <Preview key={shot.url} {...shot} icao={icao} sheet={sheet} onUse={onUse} close={()=>select(null)}/>}
  </div>;
}

function Preview({url,size,icao,sheet,onUse,close}:Omit<Props,'ref'> & {url:string;size:number;close:()=>void}) {
  const {l} = useShift();
  const image = useRef<HTMLImageElement>(null);
  const provider = useAIProvider();
  const recipient = aiName(provider);
  const lang = usePersist(s=>s.prefs.lang);
  const request = useRef<AbortController|null>(null);
  const [ready,enable] = useState(false);
  const [busy,wait] = useState(false);
  const [full,zoom] = useState(false);
  const [scan,stage] = useState<CptScan & {reader:string}>();
  const [used,applied] = useState(false);
  const [error,warn] = useState('');
  useEffect(()=>{
    wait(false);
    warn('');
    return ()=>request.current?.abort();
  },[provider]);
  async function read() {
    if (!image.current || busy) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = controller.signal;
    wait(true);
    warn('');
    try {
      const body = await prepareScreenshot(image.current,signal);
      signal.throwIfAborted();
      const response = await fetch('/api/ocr?what=cpt',{method:'POST',signal,cache:'no-store',
        headers:{'content-type':'application/json',...aiHeaders(provider)},body:JSON.stringify(body)});
      if (signal.aborted) return;
      if (response.status===401) { useLive.getState().setUi({authRequired:true}); return; }
      if (response.status===422) return warn(l('Could not read a single UTC day. Check the date and time zone, or crop to clear CPT cards.',
        'Lecture impossible pour une seule journée UTC. Vérifiez la date et le fuseau ou recadrez les cartes CPT.'));
      const failure = aiFailure(response.status,lang,provider);
      if (failure) return warn(failure);
      if (response.status===413) throw Error('size');
      if (!response.ok) throw Error('reader');
      const result:CptScan = await response.json();
      if (signal.aborted) return;
      if (result.airport && result.airport!==icao) return warn(l('Airport mismatch. Select the airport shown and paste again.',
        'Aéroport différent. Sélectionnez l’aéroport indiqué et recollez la capture.')+' ('+result.airport+')');
      if (!result.rows?.length || result.rows.length>40) throw Error('reader');
      stage({...result,reader:recipient});
    } catch (e) {
      if (!signal.aborted) warn(e instanceof Error && e.message==='size' ?
        l('Crop to the CPT cards and try again.','Recadrez les cartes CPT et réessayez.') :
        l('Screenshot reader unavailable. Retry or enter the values below using the preview.',
          'Lecteur indisponible. Réessayez ou saisissez les valeurs ci-dessous à partir de l’aperçu.'));
    } finally { if (!signal.aborted) wait(false); }
  }
  function useDraft(append:boolean) {
    if (!scan) return;
    onUse({date:scan.date,rows:append?[...sheet.rows,...scan.rows]:scan.rows});
    applied(true);
    zoom(false);
  }
  const canAppend = scan && sheet.rows.length>0 && scan.date && scan.date===sheet.date && sheet.rows.length+scan.rows.length<=40;
  return <>
    <div className={'cp-preview'+(full?' full':'')}>
      <img src={url} ref={image} alt={l('CPT screenshot preview','Aperçu de la capture CPT')} onLoad={()=>enable(true)}
        onError={()=>warn(l('Cannot open image. Try PNG or JPEG.','Image illisible. Essayez PNG ou JPEG.'))}/>
    </div>
    <div className="cp-bar">
      {!scan && <button className="btn primary" disabled={!ready || busy} onClick={read}>{busy ?
        l('Reading…','Lecture…'):l('Read screenshot','Lire la capture')}</button>}
      <button className="btn btn-sm" aria-expanded={full} onClick={()=>zoom(!full)} disabled={!ready}>
        {full?l('Fit image','Ajuster'):l('Actual size','Taille réelle')}</button>
      <button className="btn btn-sm" onClick={close}>{busy?l('Cancel','Annuler'):l('Remove image','Retirer l’image')}</button>
      <span className="small muted">{(size/1024/1024).toFixed(2)} {l('MB','Mo')}</span>
    </div>
    {!scan && <p className="small muted" role="status">{busy?l(`Reading CPT cards with ${recipient}…`,`Lecture des cartes CPT avec ${recipient}…`):
      l(`“Read screenshot” sends this image to ${recipient}. Crop out unrelated details first. You can also enter the values manually.`,
        `« Lire la capture » envoie cette image à ${recipient}. Recadrez-la au besoin. Vous pouvez aussi saisir les valeurs manuellement.`)}</p>}
    {error && <p className="src-warn" role="alert">{error}</p>}
    {scan && !used && <>
      <p role="status"><b>{icao} · {scan.date || l('Date missing','Date absente')} · UTC · {scan.reader}</b>
        {' · '+l('Check the airport, date, UTC times and rates against the image.',
          'Vérifiez l’aéroport, la date, les heures UTC et les taux sur l’image.')}</p>
      {(!scan.airport || !scan.timeBasis) && <p className="cp-warning small">{l('Confirm before importing','À confirmer avant importation')}
        {' · '+[!scan.airport && icao,!scan.timeBasis && 'UTC'].filter(Boolean).join(' · ')+' '+l('(not detected)','(non détecté)')}</p>}
      <div className="cp-scroll"><table><thead><tr><th>UTC</th><th>Plan · Mode</th><th>AAR</th><th>DEP</th></tr></thead>
        <tbody>{scan.rows.map((r,i)=><tr key={i}><td>{r.fromZ||'?'}–{r.untilZ||'?'}</td>
          <td>{r.plan||'—'}<span className="muted">{r.mode||'—'}</span></td><td>{r.aar||'—'}</td><td>{r.dep||'—'}</td></tr>)}</tbody></table></div>
      <div className="cp-bar">
        <button className="btn primary" onClick={()=>useDraft(false)}>{sheet.rows.length?
          l('Replace plans with draft','Remplacer par un brouillon'):l('Use as draft','Utiliser comme brouillon')}</button>
        {canAppend && <button className="btn" onClick={()=>useDraft(true)}>{l('Append periods','Ajouter les périodes')}</button>}
        {sheet.reviewed && <span className="small cp-warning">{l('The new draft will require review.','Le nouveau brouillon sera à vérifier.')}</span>}
      </div>
    </>}
    {used && <p role="status" className="small">{l('Check each field below before marking the draft as reviewed.',
      'Vérifiez chaque champ ci-dessous avant de valider le brouillon.')}</p>}
  </>;
}
