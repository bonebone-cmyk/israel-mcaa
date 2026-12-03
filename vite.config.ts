import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const server = process.env.MCAA_SERVER ?? 'http://localhost:3001';
const local = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(({ mode }) => {
  // `vite build --mode artifact`: in-browser edition (the whole server runs inside the page) for a Claude artifact
  const artifact = mode === 'artifact';
  return {
    root: '.',
    base: artifact ? './' : '/',
    define: { __LOCAL__: JSON.stringify(artifact) },
    resolve: artifact ? { alias: { 'node:crypto': local('./client/local/crypto.ts'), 'node:buffer': local('./client/local/buffer.ts') } } : undefined,
    build: { outDir: artifact ? 'dist-artifact' : 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
    server: {
      port: 5173,
      host: true,
      proxy: {
        '/api': server,
        '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
        '/healthz': server,
      },
    },
  };
});
