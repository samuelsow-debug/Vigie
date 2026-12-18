// Insertion order defines the default menu. A shortcut stays with its section
// even when its button moves or is hidden. Home remains available via 0.
export const sectionKeys = {
  shift: 'S', ops: '1', notams: '9', wx: '2', outlook: '3',
  demand: '4', map: '5', mail: '6', liveatc: '7', flightaware: '8',
} as const;
export type Section = keyof typeof sectionKeys;
export const defaultSections = Object.keys(sectionKeys) as Section[];

export function sectionForKey(key: string) {
  const shortcut = key.toUpperCase();
  return defaultSections.find(id => sectionKeys[id] === shortcut);
}

// Preserve the user's order and append any sections introduced after their last visit.
export function restoreSections(order: Section[], hidden: Section[]) {
  const known = (id: Section) => defaultSections.includes(id);
  return {
    sectionOrder: [...new Set([...order.filter(known), ...defaultSections])],
    hiddenSections: [...new Set(hidden.filter(known))],
  };
}
