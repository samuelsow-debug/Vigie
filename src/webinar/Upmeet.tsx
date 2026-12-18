import { useRef, useState } from 'react';
import { useShift } from '../shift/Provider';
import type { L } from '../shift/model';
import { useWebinar } from './session';
import { teamsLink, type Meeting, type Stage } from './upmeetApi';
import './upmeet.css';

function time(m:Meeting) {
  return Number.isFinite(Date.parse(m.at))?new Date(m.at).toISOString().slice(0,16).replace('T',' · ').replace(':','')+'Z':'#'+m.id;
}
function status(m:Meeting,l:L) {
  const labels:Record<Stage,string>={
    pending:l('Joining','Connexion'),in_progress:m.joined?l('Recording','Enregistrement en cours'):l('In progress','En cours'),
    pending_processing:l('Queued','En attente'),processing:l('Preparing recap','Résumé en préparation'),
    finished:l('Finished','Terminé'),failed:l('Failed','Échec'),
  };
  return labels[m.status];
}
function feedback(code:string,l:L) {
  const messages:Record<string,string>={
    key:l('Check your Upmeet token and its meeting permissions.','Vérifiez le jeton Upmeet et les droits d’accès aux réunions.'),
    limit:l('Too many requests. Wait a minute, then refresh.','Trop de demandes. Actualisez dans une minute.'),
    missing:l('This meeting is unavailable. Check My meetings.','Réunion indisponible. Consultez Mes réunions.'),
    link:l('Paste the complete HTTPS Teams join link.','Collez le lien HTTPS complet de la réunion Teams.'),
    plan:l('Check the plan and available credits in Upmeet.','Vérifiez le forfait et les crédits dans Upmeet.'),
    noText:l('Transcript unavailable. Check Upmeet after processing.','Transcription indisponible. Vérifiez Upmeet après traitement.'),
    media:l('Choose an audio or video file.','Choisissez un fichier audio ou vidéo.'),
    upload:l('Upload failed. Import the recording in Upmeet, then refresh My meetings.','Échec du transfert. Importez le fichier dans Upmeet puis actualisez Mes réunions.'),
    uncertain:l('Upmeet did not confirm the request. Check My meetings before trying again to avoid a duplicate.',
      'Upmeet n’a pas confirmé la demande. Consultez Mes réunions avant de réessayer pour éviter un doublon.'),
    rejected:l('Upmeet declined this request. Check the link, recording permissions and custom prompt availability.',
      'Upmeet a refusé la demande. Vérifiez le lien, les autorisations et la disponibilité du modèle personnalisé.'),
  };
  return messages[code]||l('Could not reach Upmeet. Check the connection or open Upmeet directly.',
    'Impossible de joindre Upmeet. Vérifiez la connexion ou ouvrez Upmeet directement.');
}
const app='https://app.upmeet.ai';
function Connection() {
  const {l}=useShift();
  const {up}=useWebinar();
  const key=useRef<HTMLInputElement>(null);
  return <>
    <div className="web-row"><b>{l('Connect Upmeet','Connexion à Upmeet')}</b>
      <a href={app+'/settings/api-console'} target="_blank" rel="noreferrer">{l('API console','Console API')} ↗</a>
    </div>
    <p>{l('Record a Teams call, upload a recording or retrieve a recap.',
      'Enregistrez un appel Teams, envoyez un fichier ou récupérez un résumé.')}</p>
    <div className="web-row">
      <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" ref={key} maxLength={4096}
        aria-label={l('Upmeet API token','Jeton API Upmeet')} placeholder={l('Upmeet API token','Jeton API Upmeet')} disabled={!!up.job}/>
      <button className="btn web-primary" disabled={!!up.job} onClick={()=>{
        if (!key.current?.value.trim()) {key.current?.focus();return;}
        const token=key.current.value.trim();key.current.value='';void up.connect(token);
      }}>{up.job?l('Connecting…','Connexion…'):l('Connect','Connecter')}</button>
    </div>
    <p className="up-privacy">{l('Vigie sends your token directly to Upmeet. It stays in this tab until you disconnect, reload or lock.',
      'Vigie transmet votre jeton directement à Upmeet et le garde dans cet onglet jusqu’à la déconnexion, au rechargement ou au verrouillage.')}</p>
  </>;
}

function Meetings() {
  const {l}=useShift();
  const {up,job}=useWebinar();
  const [mode,change]=useState<'list'|'live'|'file'>('list');
  const [url,setUrl]=useState('');
  const [name,setName]=useState('NOC Planning Webinar');
  const [file,choose]=useState<File>();
  const [noc,setNoc]=useState(true);
  const [allow,consent]=useState(false);
  const list=up.list!;
  const busy=!!up.job;
  const valid=mode==='live'?!!teamsLink(url):!!file;
  const setMode=(v:typeof mode)=>{consent(false);change(v);setUrl('');choose(undefined);};
  function create() {
    if (!valid || !allow || busy || job) return;
    consent(false);
    if (mode==='live') void up.create({url:teamsLink(url),name,noc});
    if (mode==='file' && file) void up.create({file,name,noc});
  }
  return <>
    <div className="web-row up-modes">
      <button className="btn btn-sm" aria-pressed={mode==='list'} disabled={busy} onClick={()=>{setMode('list');void up.load();}}>{l('My meetings','Mes réunions')}</button>
      <button className="btn btn-sm" aria-pressed={mode==='live'} disabled={busy} onClick={()=>setMode('live')}>{l('Record Teams','Enregistrer Teams')}</button>
      <button className="btn btn-sm" aria-pressed={mode==='file'} disabled={busy} onClick={()=>setMode('file')}>{l('Upload recording','Envoyer un fichier')}</button>
    </div>
    {mode==='list'?<>
      <div className="up-list">
        {list.meetings.map(m=><button key={m.id} disabled={busy} onClick={()=>void up.getMeeting(m.id)}>
          <b>{m.name||'#'+m.id}</b><span>{time(m)} · {status(m,l)}</span>
        </button>)}
        {!list.meetings.length && <p>{l('No meetings yet.','Aucune réunion.')}</p>}
      </div>
      <div className="web-row">
        <button className="btn btn-sm" disabled={busy} onClick={()=>void up.load(list.page)}>{l('Refresh','Actualiser')}</button>
        {list.pages>1 && <>
          <button className="btn btn-sm" disabled={busy||list.page===1} aria-label={l('Previous page','Page précédente')} onClick={()=>void up.load(list.page-1)}>←</button>
          <span>{list.page} / {list.pages}</span>
          <button className="btn btn-sm" disabled={busy||list.page>=list.pages} aria-label={l('Next page','Page suivante')} onClick={()=>void up.load(list.page+1)}>→</button>
        </>}
      </div>
    </>:<>
      <label>{l('Meeting name','Titre de la réunion')}<input type="text" value={name} disabled={busy} maxLength={255}
        onChange={e=>{setName(e.target.value);consent(false);}}/></label>
      {mode==='live'?<>
        <label>{l('Teams join link','Lien de la réunion Teams')}
          <input type="url" aria-invalid={!!url && !valid} aria-describedby="up-link-guide" value={url} autoComplete="off" spellCheck={false} disabled={busy} placeholder="https://teams.microsoft.com/…"
            onChange={e=>{setUrl(e.target.value);consent(false);}}/></label>
        <p id="up-link-guide" className="up-link-guide">{l('In Teams Calendar, open the meeting and select Share → Copy join link. A meeting ID alone won’t work.',
          'Dans le calendrier Teams, ouvrez la réunion et choisissez Partager → Copier le lien de participation. L’ID seul ne suffit pas.')}</p>
        {url && !valid && <p className="web-warn" role="alert">{feedback('link',l)}</p>}
        <p>{l('Upmeet will receive this link and request to join now. Admit its recorder in Teams. Disconnecting Vigie does not stop the recording.',
          'Upmeet recevra le lien et demandera à participer maintenant. Admettez son assistant dans Teams. La déconnexion de Vigie ne met pas fin à l’enregistrement.')}</p>
      </>:<label>{l('Recording to send to Upmeet','Enregistrement à envoyer à Upmeet')}
        <input type="file" accept="audio/*,video/*,.mp4,.m4a,.webm,.wav,.mp3,.mov" disabled={busy}
          onChange={e=>{choose(e.target.files?.[0]);consent(false);}}/></label>}
      <label className="up-check"><input type="checkbox" checked={noc} disabled={busy} onChange={e=>{setNoc(e.target.checked);consent(false);}}/>
        {l('Request the NOC email format in Upmeet','Demander le format du courriel NOC dans Upmeet')}</label>
      <p>{l('Requires custom prompts. Uncheck for the standard Upmeet recap. Your account’s usage limits and auto-sharing settings apply.',
        'Nécessite les modèles personnalisés. Décochez pour le résumé standard. Les limites et le partage automatique de votre compte s’appliquent.')}</p>
      <label className="up-check"><input type="checkbox" checked={allow} disabled={!valid||busy} onChange={e=>consent(e.target.checked)}/>
        {l('I have permission to use Upmeet for this recording and have checked sharing settings.',
          'Je suis autorisé à utiliser Upmeet pour cet enregistrement et j’ai vérifié les paramètres de partage.')}</label>
      <button className="btn web-primary" disabled={!valid || !allow || busy || !!job} onClick={create}>{busy?l('Submitting…','Envoi…'):
        mode==='live'?l('Send Upmeet to Teams now','Envoyer Upmeet dans Teams maintenant'):l('Upload to Upmeet','Transférer à Upmeet')}</button>
    </>}
  </>;
}
function Selected({applied}:{applied:()=>void}) {
  const {l}=useShift();
  const s=useWebinar();
  const {up}=s;
  const m=up.selected!;
  const [confirm,ask]=useState<'stop'|'draft'|'text'|''>('');
  const busy=!!up.job;
  const [done,notify]=useState('');
  function apply(type:'draft'|'text') {
    if ((type==='draft'?s.body:s.source).trim() && confirm!==type) {ask(type);return;}
    if (type==='draft') {s.useRecap(m.summary);notify(l('Recap copied to the editable draft.','Résumé copié dans le brouillon modifiable.'));}
    else {s.setSource(up.text);notify(l('Transcript loaded. Check it below.','Transcription chargée. Vérifiez-la ci-dessous.'));}
    ask('');applied();
  }
  return <>
    <div className="web-row">
      <button className="btn btn-sm" disabled={busy} onClick={up.back}>← {l('My meetings','Mes réunions')}</button>
      <button className="btn btn-sm" disabled={busy} onClick={()=>void up.getMeeting(m.id)}>{l('Refresh','Actualiser')}</button>
    </div>
    <div className={up.live?"up-title up-active":"up-title"} role="status"><b>{m.name||'#'+m.id}</b><p>{time(m)} · {status(m,l)}</p></div>
    {up.tracking && !up.error && <p>{l('Status updates automatically. Keep this meeting open for the recap.',
      'Le statut est actualisé automatiquement. Gardez cette réunion ouverte pour obtenir le résumé.')}</p>}
    {up.live && <div className="web-row">
      <button className="btn up-stop" disabled={busy} onClick={()=>{
        if(confirm!=='stop') ask('stop'); else {ask('');void up.stop();}
      }}>{confirm==='stop'?l('Confirm stop','Confirmer l’arrêt'):l('Stop Upmeet recording','Arrêter l’enregistrement Upmeet')}</button>
      {confirm==='stop' && <button className="btn" onClick={()=>ask('')}>{l('Cancel','Annuler')}</button>}
    </div>}
    {m.status==='failed' && <p className="web-warn">{l('Upmeet could not complete this meeting. Check the meeting in Upmeet.',
      'Upmeet n’a pas pu traiter cette réunion. Vérifiez-la dans Upmeet.')} {m.reason.replaceAll('_',' ')}</p>}
    {m.status==='finished' && <>
      {m.summary?<><label>{l('Upmeet recap','Résumé Upmeet')}
        <textarea rows={7} value={m.summary} readOnly spellCheck={false}/></label>
        <button className="btn web-primary" disabled={!!s.job || busy} onClick={()=>apply('draft')}>
          {confirm==='draft'?l('Replace email draft','Remplacer le brouillon'):l('Use recap as draft','Utiliser le résumé comme brouillon')}</button>
      </>:<p>{l('No recap available. Try the transcript.','Aucun résumé disponible. Essayez la transcription.')}</p>}
      {up.text?<><details><summary>{l('Preview transcript','Aperçu de la transcription')}</summary><textarea rows={6} readOnly value={up.text}/></details>
        <button className="btn" disabled={busy || !!s.job} onClick={()=>apply('text')}>
          {confirm==='text'?l('Replace transcript','Remplacer la transcription'):l('Use transcript','Utiliser la transcription')}</button></>:
        <button className="btn" disabled={busy} onClick={()=>{ask('');void up.getText();}}>{l('Get transcript','Récupérer la transcription')}</button>}
      {(confirm==='text'||confirm==='draft') && <button className="btn btn-sm" onClick={()=>ask('')}>{l('Cancel','Annuler')}</button>}
      {done && <p role="status">{done}</p>}
    </>}
  </>;
}
export function Upmeet({applied}:{applied:()=>void}) {
  const {l}=useShift();
  const {up}=useWebinar();
  return <div className="up-panel">
    {!up.list?<Connection/>:<>
      <div className="web-row"><b>Upmeet · {l('Connected','Connecté')}</b>
        <button className="btn btn-sm btn-quiet" disabled={up.job==='create'||up.job==='stop'} onClick={up.disconnect}>{l('Disconnect','Déconnecter')}</button>
      </div>
      {up.selected?<Selected key={up.selected.id} applied={applied}/>:<Meetings/>}
      {up.live && <p>{l('Closing this page or disconnecting leaves Upmeet running.','Fermer cette page ou se déconnecter laisse Upmeet actif.')}</p>}
    </>}
    {up.error && <p className="web-warn" role="alert">{feedback(up.error,l)}</p>}
    {up.job && up.job!=='poll' && <p role="status">{l('Contacting Upmeet…','Communication avec Upmeet…')}</p>}
    <a href={app+'/meetings/create'} target="_blank" rel="noreferrer">{l('Open Upmeet recorder','Ouvrir l’enregistreur Upmeet')} ↗</a>
  </div>;
}
