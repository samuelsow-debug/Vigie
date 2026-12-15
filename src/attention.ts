// The "needs attention" strip. A source that is down flags every airport with the same data problem: one chip then
// says so for all of them instead of one chip per airport (eleven airports, two feeds: a wall of twenty-two).
// Weather and runway flags are never grouped: each of them is about one airport.
export const ATT_GROUPED: readonly string[] = ['STALE', 'NONOTAM', 'NOATIS'];
export const ATT_GROUP_MIN = 4;

export type AttEntry<T> = { kind: 'one'; item: T } | { kind: 'group'; code: string; items: T[] };

/** Items in their order, with the data problems shared by `min` airports or more gathered where the first one stood. */
export function groupAttention<T extends { code: string }>(items: T[], min = ATT_GROUP_MIN): AttEntry<T>[] {
  const by = new Map<string, T[]>();
  for (const it of items) if (ATT_GROUPED.includes(it.code)) by.set(it.code, [...(by.get(it.code) ?? []), it]);
  const done = new Set<string>(), out: AttEntry<T>[] = [];
  for (const it of items) {
    const g = by.get(it.code);
    if (!g || g.length < min) out.push({ kind: 'one', item: it });
    else if (!done.has(it.code)) { done.add(it.code); out.push({ kind: 'group', code: it.code, items: g }); }
  }
  return out;
}
