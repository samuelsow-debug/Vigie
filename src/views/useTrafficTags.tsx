import { useEffect, useMemo, useState } from 'react';
import type { TrafficAc } from '../../shared/traffic';

export interface TrafficTags {
  visible: (id: string) => boolean;
  pick?: (aircraft: TrafficAc) => void;
}

// The default applies to new arrivals too. Individual exceptions follow the
// aircraft across position updates and source changes for this map session.
export function useTrafficTags(enabled: boolean, zoom: number, lang: string) {
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState(() => ({ all: true, exceptions: new Set<string>() }));
  const { all, exceptions } = selection;
  const fr = lang === 'fr';
  useEffect(() => {
    if (!enabled) setEditing(false);
    if (!editing) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setEditing(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [enabled, editing]);

  const tags = useMemo<TrafficTags>(() => ({
    visible: id => all !== exceptions.has(id),
    pick: editing ? aircraft => setSelection(current => {
      const next = new Set(current.exceptions);
      if (!next.delete(aircraft.h)) next.add(aircraft.h);
      return { ...current, exceptions: next };
    }) : undefined,
  }), [editing, all, exceptions]);

  const title = fr ? 'Étiquettes' : 'Tags';
  const status = exceptions.size ? (fr ? 'Sélection' : 'Custom') :
    all ? (fr ? 'Toutes' : 'All') : (fr ? 'Aucune' : 'None');
  const controls = enabled && (editing ?
    <div className="traffic-tags map-tool" role="group" aria-label={title}>
      <div>
        <button className="btn btn-sm" data-tags-all aria-pressed={all && !exceptions.size}
          onClick={() => setSelection({all:true, exceptions:new Set()})}>{fr ? 'Tout afficher' : 'Show all'}</button>
        <button className="btn btn-sm" data-tags-none aria-pressed={!all && !exceptions.size}
          onClick={() => setSelection({all:false, exceptions:new Set()})}>{fr ? 'Tout masquer' : 'Hide all'}</button>
        <button className="btn btn-sm on" data-tags-done onClick={() => setEditing(false)}>{fr ? 'Terminé' : 'Done'}</button>
      </div>
      <span>{zoom < 8 ? (fr ? 'Zoomez pour voir les étiquettes.' : 'Zoom in to see tags.') :
        (fr ? 'Touchez un avion pour modifier son étiquette.' : 'Tap an aircraft to show or hide its tag.')}</span>
    </div> :
    <button className="btn btn-sm map-tool" data-tags-edit onClick={() => setEditing(true)}>
      {title} · {status} ▾
    </button>);
  return { tags, controls };
}
