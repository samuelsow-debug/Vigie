import { StrictMode } from 'react';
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
import './simple.css';
import './comfort.css';

// The app itself (never any data) stays available when the network drops: see public/sw.js.
if (import.meta.env.PROD && 'serviceWorker' in navigator) window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
