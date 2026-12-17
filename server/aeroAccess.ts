import { env } from './http';

const protectedPreviews = new Set([
  'vigie-git-feature-airfield-observations-samuel-sows-projects.vercel.app',
  'vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app',
]);
export function permittedSite(url:URL) {
  if (env('VIGIE_AEROVIEW_DISABLED') === '1') return false;
  if (env('VERCEL_ENV') === 'preview') return protectedPreviews.has(env('VERCEL_BRANCH_URL') ?? '');
  return env('VERCEL_ENV') === 'production' && !!env('VIGIE_PASSCODE')?.trim() &&
    (url.origin === 'https://vigieaero.ca' || url.origin === 'https://www.vigieaero.ca');
}

// The display reader follows the same production origin and passcode gate as runway sensors.
// A configured direct feed takes precedence. Older previews keep their previous scope.
export function aeroAtisEnabled(url:URL) {
  if (env('AEROVIEW_ATIS_URL') || !permittedSite(url)) return false;
  return env('VERCEL_ENV') === 'production' ||
    env('VERCEL_BRANCH_URL') === 'vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app';
}
