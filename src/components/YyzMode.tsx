import { CYYZ_MODES } from '../../shared/mail';
import { useShift } from '../shift/Provider';
import { modeHint } from '../yyzMode';

export function YyzMode({ compact = false }: { compact?: boolean }) {
  const { yyzMode, setYyzMode, l } = useShift();
  const unit = yyzMode?.source === 'unit';
  const hint = modeHint(yyzMode?.mode ?? '', l('en','fr')==='fr');
  const source = unit ? l('Unit · manual','Unité · saisie') : l('CPT plan','Plan CPT');
  if (compact) return yyzMode ? <small style={{gridColumn:'1 / -1'}} title={hint || source}>
    {yyzMode.mode} · {source}
  </small> : null;
  return <div className="small" style={{padding:'8px 12px'}} data-yyz-mode>
    <label>{l('CYYZ operating mode','Mode opérationnel CYYZ')}{' '}
      <select value={unit ? yyzMode.mode : ''} onChange={e=>setYyzMode(e.target.value)}>
        <option value="">{unit ? l('Auto · clear report','Auto · effacer la saisie') : yyzMode ? source+' · '+yyzMode.mode : l('Auto · unconfirmed','Auto · à confirmer')}</option>
        {CYYZ_MODES.map(mode=><option key={mode} value={mode}>{mode}</option>)}
      </select>
    </label>
    {hint && <div>{hint}</div>}
    <div className="muted">{unit
      ? l('Unit report entered manually. Clears after 60 min or a runway change.','Mode saisi selon l’unité. Effacé après 60 min ou un changement de pistes.')
      : l('Select only a mode confirmed by the unit. Auto shows a reviewed CPT plan when available.',
          'Sélectionnez un mode confirmé par l’unité. Auto affiche le plan CPT vérifié, si disponible.')}</div>
  </div>;
}
