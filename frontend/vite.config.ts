import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The UI is served by the Express app in production (from frontend/dist), so the dev
// server proxies /api to it instead of mocking anything: one backend, both modes.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5199,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3199',
        changeOrigin: true,
      },
    },
    // The API response types are imported straight from the backend's src/types.ts,
    // which lives outside this project root.
    fs: { allow: ['..'] },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // A pattern catalog is a data-dense app: keeping chunks few keeps first paint fast.
    chunkSizeWarningLimit: 700,
  },
});
