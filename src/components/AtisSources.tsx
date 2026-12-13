import { selectArrivalBulletin } from '../../shared/atis';
import type { AtisFeed } from '../api';
import { useT } from '../i18n';
import { useLive, usePersist, type AtisSourceKey } from '../store';

const sources: AtisSourceKey[] = ['arinc', 'aeroview', 'custom', 'atisguru', 'manual'];

// A user-opened NAV CANADA page is separate from an authorized automatic feed.
// Never send a session, return URL or the rest of the watch list to the website.
export function AeroViewLink({ icao }: { icao: string }) {
  const demo = usePersist(s => s.prefs.demo);
  const fr = usePersist(s => s.prefs.lang === 'fr');
  if (demo || !/^C[A-Z]{3}$/.test(icao)) return null;
  return (
    <a className="btn btn-sm btn-quiet" href={`https://spaces.navcanada.ca/workspace/aeroview/${icao}`}
       target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none', color: 'var(--accent)' }}>
      {fr ? 'Ouvrir AeroView' : 'Open AeroView'} · {icao} <span aria-hidden="true">↗</span>
    </a>
  );
}

// Count airports once per source, using only its own usable arrival or combined
// reports. A configured endpoint, a cached error and a departure are not receipts.
export function currentReports(feed: AtisFeed, source: string, staleMin: number) {
  const now = new Date(feed.generatedAt);
  const stations = Object.values(feed.stations);
  if (!stations.length || !Number.isFinite(now.getTime())) return null;
  const count = stations.filter(st => {
    if (st.errors?.[source] || st.notes?.[source]?.startsWith('stale copy')) return false;
    const candidates = st.bulletins.filter(b => b.source === source);
    const { selected } = selectArrivalBulletin(candidates, { now, staleMin });
    return selected?.broadcastTime && now.getTime() - Date.parse(selected.broadcastTime) <= staleMin * 60_000;
  }).length;
  return `${count}/${stations.length}`;
}

export function AtisSettings() {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const health = useLive(s => s.feeds.health);
  const atis = useLive(s => s.feeds.atis);
  const fr = prefs.lang === 'fr';
  const feed = prefs.demo || atis.error ? null : atis.data as AtisFeed | null;
  const flags = prefs.demo || health.error ? undefined : health.data?.atis;
  const available = (id: string) => feed?.sources?.find(s => s.source === id)?.configured ?? flags?.[id];
  return (
    <section className="set">
      <h4>{t('set.atis')}</h4>
      {sources.map(s => {
        const manual = s === 'manual';
        const configured = manual || available(s);
        // Keep saved preferences intact. Re-enable the real switch automatically
        // when the backend starts reporting the corresponding feed.
        if (configured === false && s === 'aeroview') return (
          <div key={s} className="note" style={{ borderColor: 'var(--line)' }}>
            <strong>NAV CANADA AeroView</strong>
            <div className="muted" style={{ margin: '4px 0 8px' }}>
              {fr ? 'Accès Web uniquement. Le flux automatique nécessite un accès autorisé.'
                : 'Website only. Automatic updates require an authorized feed.'}
            </div>
            <AeroViewLink icao={prefs.selected} />
          </div>
        );
        if (configured === false && s === 'custom') return (
          <p key={s} className="small muted">
            <strong>{fr ? 'Flux personnalisé facultatif' : 'Optional custom endpoint'}</strong>{' · '}
            {fr ? 'Réservé à un autre fournisseur. ARINC utilise sa propre connexion.'
              : 'Only needed for a different provider. ARINC has its own connection.'}
          </p>
        );
        const enabled = prefs.atisSources[s];
        const requested = feed?.sources?.some(x => x.source === s && x.requested);
        const count = configured && enabled && feed && requested && !atis.loading
          ? currentReports(feed, s, prefs.staleAtisMin) : null;
        const status = prefs.demo ? (fr ? 'démo' : 'demo')
          : configured == null ? (health.error ? (fr ? 'état inconnu' : 'status unknown') : '…')
          : !configured ? t('set.notConfigured') : !enabled ? (fr ? 'désactivé' : 'off')
          : atis.error ? (fr ? 'échec de la mise à jour' : 'refresh failed') : t('set.configured');
        return (
          <label key={s} className="lyr">
            <input type="checkbox" checked={configured !== false && enabled} disabled={configured === false}
              onChange={e => patch({ atisSources: { ...prefs.atisSources, [s]: e.target.checked } })} />
            <span style={{ minWidth: 0 }}>
              {s === 'arinc' ? 'ARINC Web D-ATIS' : t(`set.atis.${s}`)}{' '}
              {!manual && <span className={`tag ${configured && enabled && !atis.error ? 'tag-ok' : 'muted'}`}
                style={{ whiteSpace: 'normal', marginLeft: 0 }}>{status}</span>}
              {count && <span className="small muted" style={{ display: 'block' }}>
                {fr ? 'ATIS à jour à la dernière actualisation' : 'Current ATIS at last refresh'} · {count}
              </span>}
            </span>
          </label>
        );
      })}
    </section>
  );
}
