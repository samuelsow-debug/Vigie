import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, /api is served by the Node server (npm run dev:api, port 8787).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
});
