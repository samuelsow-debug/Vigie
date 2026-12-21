import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, /api is served by the Node server (npm run dev:api, port 8787).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900,
    // Libraries and the text tables change less often than the app: kept in files of their own, a new version of Vigie
    // does not make every device download them again.
    rolldownOptions: { output: { codeSplitting: { groups: [
      { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|zustand|use-sync-external-store)[\\/]/, priority: 3 },
      { name: 'dnd', test: /node_modules[\\/]@dnd-kit[\\/]/, priority: 2 },
      { name: 'text', test: /[\\/]src[\\/]i18n\.ts$/, priority: 2 },
    ] } } },
  },
});
