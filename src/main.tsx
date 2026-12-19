import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './styles.css';
import './overview.css';
import './vigie2.css';
import App from './App';
import './workspace.css';
import './finder.css';

const Trial = lazy(() => import('./views/AdsbTrial'));
const params = new URLSearchParams(location.search);
const trial = params.get('preview') === 'adsbx' ||
  (import.meta.env.ADSBX_TRIAL && params.get('view') !== 'dashboard');
createRoot(document.getElementById('root')!).render(<StrictMode>{trial ? <Suspense><Trial /></Suspense> : <App />}</StrictMode>);
