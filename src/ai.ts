import { usePersist, type AIProvider, type Lang } from './store';

export type { AIProvider };

export const useAIProvider = () => usePersist(s => s.prefs.aiProvider);
export const currentProvider = () => usePersist.getState().prefs.aiProvider;
export const aiName = (provider: AIProvider = currentProvider()) => provider === 'claude' ? 'Claude' : 'OpenAI';

/** Pin each request to the provider chosen when the user submitted it. */
export function aiHeaders(provider: AIProvider = currentProvider()): Record<string, string> {
  return { 'X-Vigie-AI': provider };
}

export function aiFailure(status: number, lang: Lang, provider: AIProvider = currentProvider()): string | null {
  const fr = lang === 'fr';
  const name = aiName(provider);
  switch (status) {
    case 501: return fr
      ? `${name} n’est pas configuré. Vérifiez les fournisseurs dans les paramètres.`
      : `${name} is not configured. Check AI providers in Settings.`;
    case 402: return fr
      ? 'Le budget IA disponible ne couvre pas cette demande. Consultez les limites dans les paramètres.'
      : 'The remaining AI budget cannot cover this request. Check the limits in Settings.';
    case 429: return fr
      ? 'Limite de requêtes atteinte. Réessayez plus tard.'
      : 'Request limit reached. Try again later.';
    case 503: return fr
      ? 'Impossible de vérifier le budget IA. Réessayez plus tard.'
      : 'AI budget check unavailable. Try again later.';
    default: return null;
  }
}
