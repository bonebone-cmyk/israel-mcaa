import { defineConfig } from 'vite';

const server = process.env.MCAA_SERVER ?? 'http://localhost:3001';

export default defineConfig({
  root: '.',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': server,
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
      '/healthz': server,
    },
  },
});
