// The server accepts 20 sites per request, or 32 for AADC (server/http.ts and server/handlers.ts).
// A larger watch list must never silently lose the last stations.
import type { FeedKey } from './store';
import type { NotamFeed } from './api';
import type { Notam } from '../shared/types';

type Reader = (path: string, ids: string[]) => Promise<unknown>;

export async function fetchScope(key: FeedKey, path: string, ids: string[], read: Reader): Promise<unknown> {
  const limit = key === 'demand' ? 32 : 20;
  if (ids.length <= limit) return read(path, ids);

  // Keep ARINC session requests serial and bound the load on external feeds. If any
  // request fails, reject the refresh as a whole so the previous snapshot is retained.
  const parts = [];
  for (let i = 0; i < ids.length; i += limit) {
    const group = ids.slice(i, i + limit);
    const url = path.replace(/([?&]ids=)[^&]*/, (_, prefix) => prefix + group.join(','));
    parts.push(await read(url, group) as Record<string, unknown>);
  }
  if (key === 'notam') return combineNotams(parts as unknown as NotamFeed[]);
  const field = key === 'demand' ? 'airports' : 'stations';
  return {
    ...parts[0],
    [field]: Object.assign({}, ...parts.map(p => p[field])),
    ...(key === 'wx' ? { sources: parts.flatMap(p => p.sources) } : {}),
  };
}

function combineNotams(parts: NotamFeed[]): NotamFeed {
  const cancelled = parts.flatMap(p => p.removed.cancelled);
  const expired = parts.flatMap(p => p.removed.expired);
  const replaced = parts.flatMap(p => p.removed.replaced);
  const removed = new Set([...cancelled, ...expired, ...replaced.map(r => r.old)]);
  const byId = new Map<string, Notam>();
  const rsc: NotamFeed['rsc'] = {};
  for (const part of parts) {
    for (const n of part.notams) {
      // As in resolveNotamSet, the airport copy wins over an area copy.
      if (removed.has(n.id)) continue;
      const prev = byId.get(n.id);
      if (!prev || (prev.relation !== 'AD' && n.relation === 'AD')) byId.set(n.id, n);
    }
    for (const [id, reports] of Object.entries(part.rsc)) {
      rsc[id] = reports.filter(r => !removed.has(r.sourceId));
    }
  }
  return {
    generatedAt: parts[0].generatedAt, notams: [...byId.values()], rsc,
    perSite: Object.assign({}, ...parts.map(p => p.perSite)),
    removed: { cancelled, expired, replaced },
    parseErrors: parts.flatMap(p => p.parseErrors ?? []),
  };
}
