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


// Automatic ATIS is being tested on the protected questions preview.
export function aeroAtisEnabled() {
  return !env('AEROVIEW_ATIS_URL') && env('VIGIE_AEROVIEW_DISABLED') !== '1' &&
    env('VERCEL_ENV') === 'preview' &&
    env('VERCEL_BRANCH_URL') === 'vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app';
}
