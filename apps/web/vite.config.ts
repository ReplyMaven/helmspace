import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * `pnpm dev` here runs Vite on :5173 and proxies the API to `wrangler dev` on :8787.
 * The proxy rewrites Origin so the server's same-origin check sees its own URL.
 */
const API = 'http://localhost:8787';
const proxied = ['/api', '/oauth', '/.well-known', '/mcp', '/files', '/uploads', '/avatars'];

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
            proxy.on('proxyReq', (req: any) => req.setHeader('origin', API));
            proxy.on('proxyReqWs', (req: any) => req.setHeader('origin', API));
          },
        },
      ]),
    ),
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1500 },
});
