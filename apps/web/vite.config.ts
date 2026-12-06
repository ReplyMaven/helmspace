import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { join } from 'node:path';
// @ts-expect-error plain JavaScript, shared with the runner's own tests
import { writeTo } from '../../packages/runner/pack.mjs';

/**
 * `pnpm dev` here runs Vite on :5173 and proxies the API to `wrangler dev` on :8787.
 * The proxy rewrites this page's Origin so the server's same-origin check sees its own URL. Any other site's is
 * passed on as it is, so the server still refuses it.
 */
const API = 'http://localhost:8787';
const proxied = ['/api', '/oauth', '/.well-known', '/mcp', '/files', '/uploads', '/avatars'];
const DEV = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
const ownOrigin = (req: any) => {
  const origin = req.getHeader('origin');
  if (origin === undefined || DEV.has(String(origin))) req.setHeader('origin', API);
};

/**
 * The runner (packages/runner) is handed out by the server itself: packed into public/ under a name that carries its
 * hash, so the command Settings shows always fetches the version this server was built with.
 */
const RUNNER = writeTo(join(import.meta.dirname, 'public')) as string;

export default defineConfig({
  plugins: [react()],
  define: { 'import.meta.env.VITE_RUNNER_TGZ': JSON.stringify(RUNNER) },
  server: {
    port: 5173,
    proxy: Object.fromEntries(
      proxied.map((path) => [
        path,
        {
          target: API,
          ws: path === '/api',
          configure: (proxy: any) => {
            proxy.on('proxyReq', ownOrigin);
            proxy.on('proxyReqWs', ownOrigin);
          },
        },
      ]),
    ),
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1500 },
});
