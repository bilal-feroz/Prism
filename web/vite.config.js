import { defineConfig } from 'vite';

// base './' so the build works from any path, including GitHub Pages.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  server: { port: 5173 },
});
