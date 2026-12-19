import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, /api is served by the Node server (npm run dev:api, port 8787).
export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.ADSBX_TRIAL': JSON.stringify(
      process.env.VERCEL_ENV === 'preview' && process.env.VERCEL_GIT_COMMIT_REF === 'adsbx-trial'
    ),
  },
  server: { proxy: { '/api': 'http://localhost:8787' } },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
});
