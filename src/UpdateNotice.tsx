import { useEffect, useState } from 'react';
import { usePersist } from './store';

// Compare Vite's hashed entry point. A reload must be deliberate so drafts survive.
export function UpdateNotice() {
  const fr = usePersist(s => s.prefs.lang === 'fr');
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const current = document.querySelector('script[type="module"][src]')?.getAttribute('src');
    if (!import.meta.env.PROD || !current || available) return;
    let last = 0;
    async function check() {
      if (document.hidden || Date.now() - last < 60_000) return;
      last = Date.now();
      try {
        const response = await fetch('/', {cache:'no-store', signal:AbortSignal.timeout(8000)});
        if (!response.ok) return;
        const entry = (await response.text()).match(/<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/)?.[1];
        if (entry && entry !== current) setAvailable(true);
      } catch { /* Offline: keep the running app. */ }
    }
    void check();
    const timer = setInterval(check, 300_000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [available]);
  return available ? <div className="demo-banner" role="status">
    {fr ? 'Nouvelle version de Vigie. Enregistrez votre travail avant de recharger.' : 'Vigie update available. Save your work before reloading.'}
    <button className="btn btn-sm" onClick={() => location.reload()}>{fr ? 'Recharger' : 'Reload'}</button>
  </div> : null;
}
