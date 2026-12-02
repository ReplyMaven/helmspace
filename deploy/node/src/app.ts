import type { IncomingMessage } from 'node:http';
import { Hono } from 'hono';
import { createNodeWebSocket } from '@hono/node-ws';
import type { WSContext } from 'hono/ws';
import { Core, isPrivateHost, type Mailer, type MailMessage } from '@helmspace/core';
import { awsCredentials, diskBlobs, LiveHub, migrate, openSqlite, publicOnlyFetch, s3Blobs, sqliteDb } from '@helmspace/adapters-node';
import { consoleMailer, resendMailer, sesMailer } from '@helmspace/mail';
import { buildApp, runJobs } from '@helmspace/server';
import type { Config } from './config';
import { webApp } from './static';

type NodeEnv = { Bindings: { incoming: IncomingMessage } };

export interface NodeServerOptions {
  /** Tests collect email here instead of using the configured driver. */
  sentMail?: MailMessage[];
  /** Tests pin the clock. */
  now?: () => number;
}

/** The whole server for one process: database, files, email, live updates, the app and its routes. */
export function createNodeServer(cfg: Config, opts: NodeServerOptions = {}) {
  const sqlite = openSqlite(cfg.databasePath);
  const applied = migrate(sqlite, cfg.migrationsDir);
  if (applied.length) console.log(`migrations applied: ${applied.join(', ')}`);
  const db = sqliteDb(sqlite);
  const credentials = cfg.email.driver === 'ses' || cfg.storage.driver === 's3' ? awsCredentials() : undefined;
  const mailer: Mailer = opts.sentMail ? consoleMailer(opts.sentMail)
    : cfg.email.driver === 'ses' ? sesMailer({ region: cfg.email.region, from: cfg.mailFrom, credentials: credentials!, ...(cfg.email.configurationSet ? { configurationSet: cfg.email.configurationSet } : {}) })
    : cfg.email.driver === 'resend' ? resendMailer(cfg.email.apiKey, cfg.mailFrom)
    : consoleMailer();
  // Task files and profile photos stay apart, as they are in separate buckets on Cloudflare.
  const store = (area: string) => cfg.storage.driver === 's3'
    ? s3Blobs({ ...cfg.storage, prefix: [cfg.storage.prefix, area].filter(Boolean).join('/'), credentials: credentials! })
    : diskBlobs(`${cfg.storage.dir}/${area}`);
  const blobs = store('files');
  const userBlobs = store('user-files');
  const hub = new LiveHub();
  // Work a request defers runs on after the response; its failures are logged, never lost silently.
  const pending = new Set<Promise<unknown>>();
  const defer = (p: Promise<unknown>) => {
    const tracked = p.catch((e) => console.error('deferred work failed', e)).finally(() => pending.delete(tracked));
    pending.add(tracked);
  };
  // Outbound requests (files from a URL, webhooks, wake-up calls) never reach a private address, even through DNS.
  const outbound = cfg.allowPrivateFetch ? fetch : publicOnlyFetch();
  const makeCore = () => new Core({
    db, blobs, userBlobs, mailer, realtime: hub, defer, fetch: outbound,
    ...(opts.now ? { clock: { now: opts.now } } : {}),
    config: {
      publicUrl: cfg.publicUrl, filesUrl: cfg.filesUrl, signingSecret: cfg.signingSecret,
      ...(cfg.previousSigningSecret ? { previousSigningSecret: cfg.previousSigningSecret } : {}), mailFrom: cfg.mailFrom,
      ...(cfg.setupCode ? { setupCode: cfg.setupCode } : {}), allowPrivateFetch: cfg.allowPrivateFetch, landingPage: cfg.landingPage,
    },
  });

  const root = new Hono<NodeEnv & { Variables: { clientIp: string | null } }>();
  const ws = createNodeWebSocket({ app: root });
  // The app only ever sends "ping"; a Durable Object takes about 1 MB. Anything bigger is refused.
  ws.wss.options.maxPayload = 4 * 1024;
  // Dead connections (a laptop closed mid-session) are found and dropped instead of waiting on TCP.
  const alive = new WeakSet<object>();
  ws.wss.on('connection', (socket) => {
    alive.add(socket);
    socket.on('pong', () => alive.add(socket));
  });
  const heartbeat = setInterval(() => {
    for (const socket of ws.wss.clients) {
      if (!alive.has(socket)) {
        socket.terminate();
        continue;
      }
      alive.delete(socket);
      socket.ping();
    }
  }, 30_000);
  heartbeat.unref();
  // The client IP for rate limits: the TCP peer, or the header a trusted proxy sets. CF-Connecting-IP is never read here.
  root.use('*', async (c, next) => {
    c.set('clientIp', clientIpOf(c.env?.incoming, cfg.trustProxy ? c.req.header(cfg.trustProxy) ?? null : null, cfg.trustProxy));
    await next();
  });
  root.get('/healthz', (c) => {
    sqlite.prepare('SELECT 1').get();
    return c.json({ ok: true, sockets: hub.size });
  });
  root.use('*', webApp(cfg.webDir, cfg.publicUrl));
  root.route('/', buildApp<NodeEnv>({
    coreFor: () => makeCore(),
    // A request that only claims to be an upgrade (no Connection: upgrade) never reaches the socket server: refuse it.
    realtime: (c, socket) => !c.env?.incoming?.headers.connection?.toLowerCase().includes('upgrade') ? c.text('Expected WebSocket', 426) : ws.upgradeWebSocket(() => ({
      onOpen: (_e, s: WSContext) => hub.join(socket.workspaceId, s, socket),
      onMessage: (e, s: WSContext) => { if (e.data === 'ping') s.send('pong'); },
      onClose: (_e, s: WSContext) => hub.leave(socket.workspaceId, s),
      onError: (_e, s: WSContext) => hub.leave(socket.workspaceId, s),
    }))(c, async () => {}) as Promise<Response>,
  }) as unknown as Hono<NodeEnv & { Variables: { clientIp: string | null } }>);

  let running: Promise<void> | null = null;
  /** One run of the every-minute jobs; overlapping calls share the run in progress. */
  const jobs = () => (running ??= runJobs(makeCore()).finally(() => { running = null; }));

  return {
    app: root, hub, sqlite, jobs, makeCore,
    injectWebSocket: ws.injectWebSocket,
    /** Waits for deferred work, then closes the database. */
    async close() {
      clearInterval(heartbeat);
      await running;
      await Promise.allSettled([...pending]);
      sqlite.close();
    },
    /** Deferred work still running (tests wait on it). */
    settle: async () => { while (pending.size) await Promise.allSettled([...pending]); },
  };
}

/**
 * The client IP: the trusted proxy's header when one is configured and the connection comes from the proxy, otherwise
 * the TCP peer. The proxy is taken to be on this machine or a private network (loopback, a Docker network, a VPC); a
 * connection from a public address went around it, so what it says in the header is ignored.
 */
export function clientIpOf(incoming: IncomingMessage | undefined, header: string | null, trustProxy?: string): string | null {
  const peer = incoming?.socket?.remoteAddress ?? null;
  if (trustProxy && header && peer && isPrivateHost(peer.includes(':') ? `[${peer}]` : peer)) {
    // X-Forwarded-For lists every hop; the trusted proxy appends the address it saw last.
    const hops = header.split(',').map((h) => h.trim()).filter(Boolean);
    const ip = trustProxy === 'x-forwarded-for' ? hops.at(-1) : hops[0];
    if (ip) return ip;
  }
  return peer;
}
