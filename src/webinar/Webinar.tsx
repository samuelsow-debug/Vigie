import { useEffect, useRef, useState } from 'react';
import { aiFailure, aiName } from '../ai';
import { webinarLimit } from '../../shared/webinar';
import { useShift } from '../shift/Provider';
import { usePersist } from '../store';
import { Icon } from '../ui';
import { saveText } from './text';
import { Upmeet } from './Upmeet';
import { useWebinar } from './session';
import './webinar.css';

export function WebinarLink() {
  const {l,selectCall,open}=useShift();
  return <button className="btn btn-sm" onClick={()=>{
    selectCall('webinar'); open('brief'); usePersist.getState().patchPrefs({view:'shift'});
  }}>{l('Webinar email','Courriel du webinaire')} →</button>;
}
const clock=(seconds:number)=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
function Progress() {
  const {l}=useShift();
  const {job,live,progress:p,stop,cancel}=useWebinar();
  if (!job) return null;
  const phase={
    opening:l('Opening audio…','Ouverture de l’audio…'),
    loading:l('Loading speech model','Chargement du modèle')+(p.mb?' · '+p.mb+l(' MB',' Mo'):'…'),
    listening:l('Listening','Écoute en cours'),transcribing:l('Transcribing','Transcription'),
    finishing:l('Finishing transcript…','Fin de la transcription…'),
  };
  const ongoing=live && p.phase!=='finishing';
  return <>
    <b role="status">{job==='email'?l('Drafting email…','Rédaction…'):job==='text'?l('Importing…','Importation…'):
      <>{ongoing && <span className={'web-dot'+(p.voice?' active':'')}/>}
        {ongoing && p.phase==='loading' && l('Listening · ','Écoute · ')}{phase[p.phase]}
        {' · '+clock(p.seconds)}{p.duration>0?' / '+clock(p.duration):''}</>}</b>
    {ongoing && <button className="btn" onClick={stop}>{l('Stop listening','Arrêter l’écoute')}</button>}
    <button className="btn btn-quiet" onClick={cancel}>{l('Cancel','Annuler')}</button>
  </>;
}
export function WebinarStatus() {
  const {tab,callScope,ready,l}=useShift();
  const view=usePersist(s=>s.prefs.view);
  const {job,up}=useWebinar();
  const inWebinar=view==='shift' && tab==='brief' && callScope==='webinar';
  if (!ready || (!job && !up.tracking && up.job!=='create') || inWebinar) return null;
  return <div className="web-banner"><WebinarLink/><Progress/>
    {(up.tracking || up.job==='create') && <b>Upmeet · {up.live?l('Recording requested','Enregistrement demandé'):l('Processing','Traitement en cours')}</b>}</div>;
}

export function Webinar() {
  const {l}=useShift();
  const s=useWebinar();
  const provider=aiName(s.provider);
  const lang=usePersist(state=>state.prefs.lang);
  const textFile=useRef<HTMLInputElement>(null), media=useRef<HTMLInputElement>(null);
  const [confirm,ask]=useState<'clear'|'replace'|''>('');
  useEffect(()=>ask(''),[s.provider]);
  const [copied,copy]=useState('');
  const busy=!!s.job;
  const [expanded,expand]=useState(false);
  const jump=(id:string)=>{
    const target=document.getElementById(id);
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'start'});
  };
  const messages:Record<string,string>={
    permission:l('Capture did not start. Allow access or choose a recording.','Écoute non démarrée. Autorisez l’accès ou choisissez un enregistrement.'),
    noAudio:l('No shared audio. Choose the webinar tab and enable tab audio.','Aucun son partagé. Sélectionnez l’onglet du webinaire et activez son audio.'),
    quiet:l('No speech detected. Check the audio source.','Aucune parole détectée. Vérifiez la source audio.'),
    model:l('Could not load the on-device model. Check access to Hugging Face or import a transcript.',
      'Modèle local indisponible. Vérifiez l’accès à Hugging Face ou importez une transcription.'),
    speech:l('Transcription stopped. Check any partial text.','Transcription interrompue. Vérifiez le texte partiel.'),
    partial:l('Recording could not be fully decoded. Check the partial transcript.','Décodage incomplet. Vérifiez la transcription partielle.'),
    codec:l('No readable audio track. Try a WAV or MP3 export or a transcript.','Aucune piste audio lisible. Essayez un fichier WAV, MP3 ou une transcription.'),
    backlog:l('Audio processing fell behind. The transcript is incomplete. Try importing the recording.','Transcription incomplète. Importez l’enregistrement.'),
    long:l('Source too long. Split it into shorter parts.','Source trop longue. Divisez-la en plusieurs parties.'),
    empty:l('No supported airport updates found. Check the station names, rates and source wording.','Aucune mise à jour vérifiable. Vérifiez les indicatifs, les taux et le contenu.'),
    draft:l('No complete draft returned. Your source is intact. Try again.','Aucun brouillon complet. La source est conservée. Réessayez.'),
  };
  const draftError=s.error.startsWith('ai:') ?
    (aiFailure(Number(s.error.slice(3)),lang,s.provider) ?? messages.draft) :
    ['empty','draft','long'].includes(s.error) ? messages[s.error] : '';
  const importFile=(file?:File)=>{if(file && !busy){ask('');void s.start(file);}};
  const generate=()=>{
    copy(''); ask('');
    if (s.body && confirm!=='replace') {ask('replace');return;}
    void s.start('email');
  };
  return <section className="webinar" aria-label={l('Webinar email','Courriel du webinaire')}>
    <div className="web-source" id="web-start" tabIndex={-1}>
      <div className="web-row web-heading">
        <h2><span aria-hidden="true">1</span>{l('Planning webinar','Webinaire de planification')}</h2>
        <button className="btn btn-sm web-jump" onClick={()=>jump('web-review')}>{l('Draft ↓','Brouillon ↓')}</button>
        <button className="btn btn-quiet btn-sm" disabled={busy || !(s.source||s.notes||s.body)} onClick={()=>ask('clear')}>
          {l('Clear','Effacer')}</button>
      </div>
      {confirm==='clear' && <div className="web-row">
        <span>{l('Remove transcript, notes and draft?','Effacer la transcription, les notes et le brouillon ?')}</span>
        <button className="btn" disabled={busy} onClick={()=>{s.clear();ask('');copy('');}}>{l('Confirm clear','Confirmer')}</button>
        <button className="btn" onClick={()=>ask('')}>{l('Cancel','Annuler')}</button>
      </div>}
      <div className="web-row up-method" role="group" aria-label={l('Recording source','Source de l’enregistrement')}>
        <button className="btn" aria-pressed={s.up.shown} disabled={busy} onClick={()=>s.up.show(true)}>Upmeet{s.up.live?' ●':''}</button>
        <button className="btn" aria-pressed={!s.up.shown} disabled={s.up.live || !!s.up.job} onClick={()=>s.up.show(false)}>
          {l('On this device','Sur cet appareil')}</button>
      </div>
      {s.up.shown?<Upmeet applied={()=>{ask('');copy('');}}/>:<div className="web-input" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();importFile(e.dataTransfer.files[0]);}}>
        <div className="web-row web-listen">
          <b>{l('Listen live','Écoute en direct')}</b>
          <select aria-label={l('Spoken language','Langue parlée')} value={s.language} disabled={busy} onChange={e=>s.chooseLanguage(e.target.value)}>
            <option value="english">{l('English','Anglais')}</option><option value="french">{l('French','Français')}</option>
          </select>
          {!!navigator.mediaDevices?.getDisplayMedia && <button className="btn" disabled={busy}
            onClick={()=>{ask('');void s.start('tab');}}>{l('Share tab audio','Partager le son de l’onglet')}</button>}
          {!!navigator.mediaDevices?.getUserMedia && <button className="btn" disabled={busy}
            onClick={()=>{ask('');void s.start('mic');}}>{l('Microphone','Microphone')}</button>}
        </div>
        <p>{l('With permission, share the webinar tab with audio enabled or use a microphone. Keep Vigie open.',
          'Avec autorisation, partagez l’onglet du webinaire avec le son ou utilisez un microphone. Gardez Vigie ouvert.')}</p>
        <div className="web-row web-files">
          <b>{l('Import','Importer')}</b>
          <input type="file" hidden ref={media} aria-label={l('Recording file','Enregistrement')} accept="audio/*,video/*,.m4a,.mp3,.wav,.mp4,.webm,.mov"
            onChange={e=>{importFile(e.target.files?.[0]);e.target.value='';}}/>
          <input type="file" hidden ref={textFile} aria-label={l('Transcript file','Fichier de transcription')} accept=".txt,.md,.srt,.vtt,.docx"
            onChange={e=>{importFile(e.target.files?.[0]);e.target.value='';}}/>
          <button className="btn" disabled={busy} onClick={()=>media.current?.click()}>{l('Audio or video','Audio ou vidéo')}</button>
          <button className="btn" disabled={busy} onClick={()=>textFile.current?.click()}>{l('Import transcript','Importer la transcription')}</button>
        </div>
        <p>{l('Drop a recording, TXT, DOCX, VTT or SRT here. Imports append to the transcript. Audio stays on this device. First use downloads about 100 MB.',
          'Déposez un enregistrement, TXT, DOCX, VTT ou SRT ici. Chaque import est ajouté à la suite. Audio traité sur cet appareil. Premier téléchargement d’environ 100 Mo.')}</p>
        {busy && s.job!=='email' && <div className="web-row web-progress"><Progress/></div>}
        {s.error && !draftError && <p role="alert" className="web-warn">{messages[s.error]||l('Unable to read this source. Try another format or paste text.',
          'Lecture impossible. Essayez un autre format ou collez du texte.')}</p>}
      </div>}
      <div className="web-row">
        <label htmlFor="web-transcript">{l('Transcript','Transcription')}</label>
        {s.input && <span className={s.input.length>webinarLimit?'web-warn':''}>{s.input.length.toLocaleString()} / {webinarLimit.toLocaleString()} {l('incl. notes','notes comprises')}</span>}
        {s.source && <button className="btn btn-sm" onClick={()=>saveText(s.source)}>{l('Save TXT','Enregistrer TXT')}</button>}
      </div>
      <textarea id="web-transcript" value={s.source} rows={s.source ? 7 : 4} readOnly={busy} spellCheck={false}
        placeholder={l('Paste the transcript here or add a recording above.','Collez la transcription ici ou ajoutez un enregistrement.')}
        onChange={e=>s.setSource(e.target.value)}/>
      <label htmlFor="web-notes">{l('Raw notes','Notes brutes')}</label>
      <textarea id="web-notes" value={s.notes} rows={3} readOnly={s.job==='email'} spellCheck={false}
        placeholder={l('Add notes during the call, or use notes alone.','Ajoutez des notes pendant l’appel ou utilisez uniquement vos notes.')}
        onChange={e=>s.setNotes(e.target.value)}/>
    </div>
    <div className="web-draft" id="web-review" tabIndex={-1}>
      <div className="web-row web-heading">
        <h2><span aria-hidden="true">2</span>{l('Email draft','Brouillon')}</h2>
        <span className="web-format">{s.recap?'Upmeet':s.draftProvider?aiName(s.draftProvider)+' · EN · NOC':'EN · NOC'}</span>
        <button className="btn btn-sm web-jump" onClick={()=>jump('web-start')}>Source ↑</button>
      </div>
      <p>{s.up.shown?l(`Use an Upmeet recap directly. Only Generate email sends your transcript and notes to ${provider} for a new draft.`,
        `Utilisez le résumé Upmeet tel quel. Seul le bouton Générer le courriel envoie la transcription et les notes à ${provider} pour un autre brouillon.`):
        l(`Generate email sends only your transcript and notes to ${provider}. No live data is added.`,
          `Générer le courriel envoie uniquement la transcription et les notes à ${provider}. Aucune donnée en direct n’est ajoutée.`)}</p>
      {(s.input.length>webinarLimit || draftError) && <p role="alert" className="web-warn">{s.input.length>webinarLimit?messages.long:draftError}</p>}
      {s.job==='email' && <div className="web-row web-progress"><Progress/></div>}
      {(!s.up.shown || !!s.input) && <div className="web-row">
        <button className={s.body?'btn':'btn web-primary'} disabled={busy || !s.input || s.input.length>webinarLimit} onClick={generate}>
          {confirm==='replace'?l('Replace current draft','Remplacer le brouillon'):l('Generate email','Générer le courriel')}</button>
        {!s.input && <span>{l('Add a transcript or notes to begin.','Ajoutez une transcription ou des notes.')}</span>}
        {confirm==='replace' && <button className="btn" onClick={()=>ask('')}>{l('Cancel','Annuler')}</button>}
      </div>}
      {s.stale && <p className="web-warn" role="status">{l('Source changed. The draft reflects earlier text.','Source modifiée. Ce brouillon reflète le texte précédent.')}</p>}
      {!!s.draft?.withheld && <p className="web-warn" role="status">{s.draft.withheld}
        {s.draft.withheld===1?l(' item omitted. Check the transcript.',' élément écarté. Vérifiez la transcription.'):
          l(' items omitted. Check the transcript.',' éléments écartés. Vérifiez la transcription.')}</p>}
      <textarea id="web-body" lang="en" aria-label={l('Webinar email body','Corps du courriel')} value={s.body} readOnly={s.job==='email'} rows={expanded?24:10} spellCheck={false}
        placeholder={l('Airport bullets will appear here. You can edit them before copying.','Les points par aéroport apparaîtront ici. Modifiez-les avant de les copier.')}
        onChange={e=>{s.edit(e.target.value);copy('');ask('');}}/>
      <div className="web-row">
        <button className="btn web-primary" disabled={!s.body.trim()||s.job==='email'} onClick={async()=>{
          try {await navigator.clipboard.writeText(s.body);copy(l('Copied','Copié'));}
          catch {copy(l('Select and copy the draft manually.','Sélectionnez et copiez le texte.'));}
        }}><Icon.copy/>{l('Copy email','Copier le courriel')}</button>
        <button className="btn" disabled={!s.body.trim()||s.job==='email'} onClick={()=>saveText(s.body,true)}>{l('Save .eml','Enregistrer .eml')}</button>
        <button className="btn btn-sm web-expand" aria-controls="web-body" aria-pressed={expanded}
          aria-label={l('Enlarge draft','Agrandir le brouillon')} title={l('Enlarge draft','Agrandir le brouillon')} onClick={()=>expand(!expanded)}>
          {expanded?<Icon.collapse/>:<Icon.expand/>}
        </button>
        {copied && <span role="status">{copied}</span>}
      </div>
      <p>{l('Verify airports, rates and times. Vigie does not send email. Text clears on reload or lock.',
        'Vérifiez les aéroports, taux et heures. Vigie n’envoie aucun courriel. Texte effacé au rechargement ou au verrouillage.')}</p>
      {s.draft && <details>
        <summary>{l('Source excerpts for the generated draft','Extraits du brouillon généré')} ({s.draft.evidence.length})</summary>
        {s.draft.evidence.map((x,i)=><div className="web-proof" key={i}><b>{x.station} · {x.line}</b><p>{x.quote}</p></div>)}
      </details>}
      <details>
        <summary>{l('NOC email format','Format du courriel NOC')}</summary>
        <p>CYUL · CYYZ · CYYC · CYVR</p>
        <p>{l('CYYT, CYHZ, CYWG and CYEG only for significant impacts.','CYYT, CYHZ, CYWG et CYEG en cas d’impact significatif uniquement.')}</p>
        <p>{l('RWY and AARxx, CYYZ mode on the same line. Then weather, WIP or outages, TMIs and capacity. HHMMZ. Omit anything absent.',
        'RWY et AARxx, mode CYYZ sur la même ligne. Puis météo, travaux ou pannes, TMI et capacité. HHMMZ. Omettre les éléments absents.')}</p>
      </details>
    </div>
  </section>;
}
