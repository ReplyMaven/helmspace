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
 * The runner (packages/runner) is handed out by the server itself, packed into public/: runner.tgz, the address the
 * command names and that never changes, and runner-<version>.tgz with runner.json, which say which version is current.
 */
writeTo(join(import.meta.dirname, 'public'));

export default defineConfig({
  plugins: [react()],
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
