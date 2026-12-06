// A tier that has sub-tiers (e.g. 2, 2.1 … 2.11): the facilities of the base tier and what each sub-tier adds to the
// one before it. Computed from the tiers served by /api/tiers (ATFM Policy Manual, held on the server) — no tier
// content is in this file. Tapping a step selects that tier.
import { tierFamily, type GdpTier } from '../../shared/gdp';
import { useT } from '../i18n';

export function TierBuildUp({ tiers, selected, onSelect }: { tiers: GdpTier[]; selected: string | null; onSelect: (name: string) => void }) {
  const t = useT();
  const fam = tierFamily(tiers, selected);
  if (!fam) return null;
  const all = [fam.base, ...fam.steps];
  const sel = all[fam.at];
  return (
    <div className="tier-bu" data-tier-bu>
      <p className="tier-bu-sum" data-tier-sum>
        <b>{sel.name}</b>{' = '}
        {fam.at === 0 ? t('gdp.bu.isBase') : (
          <>{fam.base.name}{fam.extra.length > 0 && <> + <span className="mono">{fam.extra.join(' ')}</span></>}{fam.less.length > 0 && <> − <span className="mono">{fam.less.join(' ')}</span></>}</>
        )}
      </p>
      <ol className="tier-bu-list" aria-label={t('gdp.bu.title', { base: fam.base.name })}>
        {all.map((s, i) => {
          const diff = [s.added.length ? `+ ${s.added.join(' ')}` : '', s.removed.length ? `− ${s.removed.join(' ')}` : ''].filter(Boolean).join(' ');
          return (
            <li key={s.name} className={i === 0 ? 'base' : ''}>
              <button type="button" className={`tier-bu-step${i <= fam.at ? ' in' : ''}${i === fam.at ? ' sel' : ''}`} aria-pressed={i === fam.at} data-step={s.name} onClick={() => onSelect(s.name)}>
                <b>{i === 0 ? s.name : s.label}</b>
                <span className="mono">{i === 0 ? s.codes.join(' ') : diff || t('gdp.bu.same')}</span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="small muted">{t('gdp.bu.help')}</p>
    </div>
  );
}
