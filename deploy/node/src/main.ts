import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { ConfigError, readConfig } from './config';
import { createNodeServer } from './app';

/**
 * The Node entry point. In the Docker image the web app and the migrations sit beside the server (/app/web,
 * /app/migrations); run from the repository (src or dist), they are at their source paths.
 */
const here = dirname(fileURLToPath(import.meta.url));
const image = { webDir: join(here, '..', 'web'), migrationsDir: join(here, '..', 'migrations') };
const repo = { webDir: join(here, '../../../apps/web/dist'), migrationsDir: join(here, '../../../packages/db/migrations/sqlite') };
const defaults = existsSync(image.migrationsDir) ? image : repo;

let cfg;
try {
  cfg = readConfig(process.env, defaults);
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}
mkdirSync(dirname(cfg.databasePath), { recursive: true });

if (cfg.filesUrl === cfg.publicUrl && cfg.publicUrl.startsWith('https://')) {
  console.warn('FILES_URL is not set: uploaded files are served from the app\'s own address. A separate one is safer (see SECURITY.md).');
}
const server = createNodeServer(cfg);
const http = serve({ fetch: server.app.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
  console.log(`Helmspace on ${cfg.publicUrl} (listening on ${info.address}:${info.port})`);
  console.log(`email: ${cfg.email.driver}, files: ${cfg.storage.driver}, database: ${cfg.databasePath}`);
});
server.injectWebSocket(http);

// The every-minute jobs (reminders, schedules, emails, cleanup), on the minute, as a Worker cron runs them.
let timer: NodeJS.Timeout | undefined;
const tick = () => {
  void server.jobs();
  timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
};
timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));

/**
 * Stops in order, inside Docker's 10-second grace, leaving Litestream time for its last sync: no new jobs, live
 * sockets told to reconnect elsewhere, requests in flight allowed to finish (7 seconds at most), deferred work (emails,
 * nudges) waited for, and only then the database closed.
 */
let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: stopping`);
  clearTimeout(timer);
  server.hub.closeAll();
  const closed = new Promise<void>((resolve) => http.close(() => resolve()));
  (http as unknown as { closeIdleConnections?: () => void }).closeIdleConnections?.();
  await Promise.race([closed, new Promise((r) => setTimeout(r, 7_000))]);
  await server.settle();
  await server.close();
  process.exit(0);
}
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
