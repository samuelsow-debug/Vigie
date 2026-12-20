import { useCallback, useEffect, useRef, useState } from 'react';
import type { StaffingScanRow } from '../../shared/briefingInputs';
import { prepareScreenshot } from '../cptImage';
import { aiFailure, aiHeaders, aiName, useAIProvider } from '../ai';
import { useLive, type Lang } from '../store';

const formats = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'];

/** Extraction creates an editable draft. It never saves or marks inputs reviewed. */
export function StaffingScreenshot({ language, disabled, onUse }: {
  language: Lang; disabled: boolean; onUse: (rows: StaffingScanRow[]) => void;
}) {
  const l = useCallback((en: string, fr: string) => language === 'fr' ? fr : en, [language]);
  const provider = useAIProvider(), recipient = aiName(provider);
  const picker = useRef<HTMLInputElement>(null), panel = useRef<HTMLDivElement>(null), image = useRef<HTMLImageElement>(null);
  const request = useRef<AbortController | null>(null);
  const [shot, setShot] = useState<string>();
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [used, setUsed] = useState(false);
  const [error, setError] = useState(''), [scan, setScan] = useState<StaffingScanRow[] | null>(null);
  const select = useCallback((file: Blob | null) => {
    request.current?.abort(); setBusy(false); setError(''); setScan(null); setUsed(false); setReady(false);
    if (!file) { setShot(undefined); return; }
    if (!file.size || file.size > 25 * 1024 * 1024 || !formats.includes(file.type)) {
      setError(l('Choose a PNG, JPEG or WebP screenshot up to 25 MB.', 'Choisissez une capture PNG, JPEG ou WebP de 25 Mo maximum.')); return;
    }
    setShot(URL.createObjectURL(file));
  }, [l]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot); }, [shot]);
  useEffect(() => { request.current?.abort(); setBusy(false); return () => request.current?.abort(); }, [provider]);
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (disabled || e.defaultPrevented || !e.clipboardData || panel.current?.closest('[hidden], [inert]')) return;
      if (document.querySelector('dialog[open]') && !panel.current?.closest('dialog[open]')) return;
      const file = Array.from(e.clipboardData.files).find(f => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); select(file); }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [disabled, select]);
  const pasteImage = async () => {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = formats.find(t => item.types.includes(t));
        if (type) { select(await item.getType(type)); return; }
      }
    } catch { /* Native paste and the file picker remain available. */ }
    setError(l('Copy an image and use Ctrl+V / ⌘V here, or choose an image.', 'Copiez une image et utilisez Ctrl+V / ⌘V ici, ou choisissez une image.'));
  };
  const read = async () => {
    if (!image.current || disabled || busy) return;
    const ac = new AbortController(); request.current = ac; setBusy(true); setError('');
    try {
      const body = await prepareScreenshot(image.current, ac.signal);
      const response = await fetch('/api/ocr?what=staffing', { method: 'POST', signal: ac.signal, cache: 'no-store',
        headers: { 'content-type': 'application/json', ...aiHeaders(provider) }, body: JSON.stringify(body) });
      if (ac.signal.aborted) return;
      if (response.status === 401) { useLive.getState().setUi({ authRequired: true }); return; }
      const failure = aiFailure(response.status, language, provider);
      if (failure) { setError(failure); return; }
      if (!response.ok) throw Error('reader');
      const result: unknown = await response.json();
      const rows = (result as { rows?: StaffingScanRow[] })?.rows;
      if (!Array.isArray(rows) || !rows.length || rows.length > 64 || rows.some(r => !r ||
        ['icao', 'unit', 'date', 'from', 'until', 'timeBasis', 'available', 'required', 'status', 'aarLimit', 'notes'].some(k => typeof r[k as keyof StaffingScanRow] !== 'string'))) throw Error('reader');
      if (!ac.signal.aborted) setScan(rows);
    } catch {
      if (!ac.signal.aborted) setError(l('The screenshot could not be read. Retry, crop to a clear table, or enter the values manually.',
        'La capture n’a pas pu être lue. Réessayez, recadrez le tableau ou saisissez les valeurs manuellement.'));
    } finally { if (!ac.signal.aborted) setBusy(false); }
  };
  return <div className="cp-shot" ref={panel} onDragOver={e => { if (!disabled && e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
    onDrop={e => { if (!disabled && e.dataTransfer.files.length) { e.preventDefault(); select(e.dataTransfer.files[0]); } }}>
    <div className="cp-bar"><div className="cp-shot-heading"><b>{l('Staffing screenshot', 'Capture des effectifs')}</b>
      <p className="small muted">{l('Crop to unit totals and periods. Exclude names and unrelated details.', 'Recadrez les totaux et les périodes des unités. Excluez les noms et détails sans lien.')}</p></div>
      <input hidden type="file" ref={picker} accept={formats.join(',')} aria-label={l('Staffing screenshot file', 'Fichier de capture des effectifs')}
        onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) select(file); }} />
      <button type="button" className="btn" disabled={disabled} onClick={() => void pasteImage()}>{l('Paste screenshot', 'Coller une capture')}</button>
      <button type="button" className="btn" disabled={disabled} onClick={() => picker.current?.click()}>{l('Choose image', 'Choisir une image')}</button></div>
    {shot && <><div className="cp-preview"><img src={shot} ref={image} alt={l('Staffing screenshot preview', 'Aperçu de la capture des effectifs')}
      onLoad={() => setReady(true)} onError={() => setError(l('Cannot open image. Try PNG or JPEG.', 'Image illisible. Essayez PNG ou JPEG.'))} /></div>
      <div className="cp-bar">{!scan && <button type="button" className="btn primary" disabled={!ready || busy || disabled} onClick={() => void read()}>{busy ? l('Reading…', 'Lecture…') : l('Read screenshot', 'Lire la capture')}</button>}
        <button type="button" className="btn btn-sm" onClick={() => select(null)}>{busy ? l('Cancel', 'Annuler') : l('Remove image', 'Retirer l’image')}</button></div>
      {!scan && <p className="small muted">{l(`“Read screenshot” sends this image to ${recipient}. Check every extracted value before saving.`,
        `« Lire la capture » envoie cette image à ${recipient}. Vérifiez chaque valeur extraite avant d’enregistrer.`)}</p>}
      {scan && !used && <><p className="small">{scan.length} {l('periods read. Dates, time zones and missing fields require review.', 'périodes lues. Vérifiez les dates, les fuseaux et les champs manquants.')}</p>
        <div className="cp-scroll"><table><thead><tr><th>{l('Unit', 'Unité')}</th><th>{l('Period as printed', 'Période affichée')}</th><th>{l('Available / required', 'Disponibles / requis')}</th></tr></thead>
          <tbody>{scan.map((row, index) => <tr key={index}><td>{row.icao || '?'} · {row.unit === 'tower' ? l('Tower', 'Tour') : row.unit === 'terminal' ? l('Terminal', 'Terminal') : '?'}</td>
            <td>{row.date || '?'} · {row.from || '?'}–{row.until || '?'} {row.timeBasis || '?'}</td><td>{row.available || '?'} / {row.required || '?'}</td></tr>)}</tbody></table></div>
        <button type="button" className="btn primary" disabled={disabled} onClick={() => { onUse(scan); setUsed(true); }}>{l('Use as draft', 'Utiliser comme brouillon')}</button></>}
      {used && <p className="small" role="status">{l('Draft added below. Review the periods and sources before saving for briefings.', 'Brouillon ajouté ci-dessous. Vérifiez les périodes et les sources avant d’enregistrer pour les briefings.')}</p>}</>}
    {error && <p className="wb-warning" role="alert">{error}</p>}
  </div>;
}
