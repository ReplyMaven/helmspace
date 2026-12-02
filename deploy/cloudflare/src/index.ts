import type { Context } from 'hono';
import { Core, type Mailer, type MailMessage } from '@helmspace/core';
import { cloudflareMailer, d1Db, durableObjectRealtime, r2Blobs, type SendEmailBinding } from '@helmspace/adapters-cloudflare';
import { consoleMailer, resendMailer, sesMailer } from '@helmspace/mail';
import { absoluteOgImage, buildApp, namesPreview, runJobs, type AppEnv } from '@helmspace/server';

export { WorkspaceRoom } from '@helmspace/adapters-cloudflare';

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  /** Profile photos (helmspace-user-files), kept apart from task files. */
  USER_FILES: R2Bucket;
  ROOM?: DurableObjectNamespace;
  EMAIL?: SendEmailBinding;
  PUBLIC_URL: string;
  FILES_URL?: string;
  SIGNING_SECRET: string;
  /** The signing secret being replaced, during a rotation (docs/configuration.md). */
  SIGNING_SECRET_PREVIOUS?: string;
  SETUP_CODE?: string;
  MAIL_FROM: string;
  /** `memory` is for tests: emails go to `sentMail`. */
  EMAIL_DRIVER: 'cloudflare' | 'resend' | 'ses' | 'console' | 'memory';
  RESEND_API_KEY?: string;
  /** SES: the region, and an IAM user's key pair allowed ses:SendEmail (secrets). */
  SES_REGION?: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  SES_CONFIGURATION_SET?: string;
  ALLOW_PRIVATE_FETCH?: string;
  LANDING_PAGE?: string;
  /** The web app's files (wrangler assets binding). */
  ASSETS?: Fetcher;
}

export const sentMail: MailMessage[] = [];

/**
 * Test hooks, live only with EMAIL_DRIVER=memory (tests): `now` fixes the clock when set, and every task a request or
 * cron defers lands in `deferred`, so a test can wait for that work instead of polling for its effects.
 */
export const testing: { now: number | null; deferred: Promise<unknown>[] } = { now: null, deferred: [] };

function mailer(env: Env): Mailer {
  switch (env.EMAIL_DRIVER) {
    case 'cloudflare':
      if (!env.EMAIL) throw new Error('EMAIL_DRIVER=cloudflare needs the EMAIL send_email binding');
      return cloudflareMailer(env.EMAIL, env.MAIL_FROM);
    case 'resend':
      if (!env.RESEND_API_KEY) throw new Error('EMAIL_DRIVER=resend needs the RESEND_API_KEY secret');
      return resendMailer(env.RESEND_API_KEY, env.MAIL_FROM);
    case 'ses': {
      const { SES_REGION: region, AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env;
      if (!region || !accessKeyId || !secretAccessKey) throw new Error('EMAIL_DRIVER=ses needs SES_REGION and the AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY secrets');
      return sesMailer({
        region, from: env.MAIL_FROM, credentials: async () => ({ accessKeyId, secretAccessKey }),
        ...(env.SES_CONFIGURATION_SET ? { configurationSet: env.SES_CONFIGURATION_SET } : {}),
      });
    }
    case 'console':
      return consoleMailer();
    case 'memory':
      return consoleMailer(sentMail);
    default:
      throw new Error('EMAIL_DRIVER must be cloudflare, resend, ses, console or memory (tests)');
  }
}

export function makeCore(env: Env, waitUntil?: (p: Promise<unknown>) => void): Core {
  if (!env.SIGNING_SECRET) throw new Error('SIGNING_SECRET is not set');
  // It signs links and codes and seals stored secrets: as on Node, a short one is refused.
  if (env.SIGNING_SECRET.length < 32) throw new Error('SIGNING_SECRET must be at least 32 characters (openssl rand -hex 32). To replace a shorter one without losing stored tokens, keep it as SIGNING_SECRET_PREVIOUS: see docs/configuration.md#rotating-the-signing-secret');
  return new Core({
    db: d1Db(env.DB),
    blobs: r2Blobs(env.FILES),
    userBlobs: r2Blobs(env.USER_FILES),
    mailer: mailer(env),
    ...(env.ROOM ? { realtime: durableObjectRealtime(env.ROOM) } : {}),
    ...(waitUntil ? { defer: env.EMAIL_DRIVER === 'memory' ? (p) => { testing.deferred.push(p); waitUntil(p); } : waitUntil } : {}),
    ...(env.EMAIL_DRIVER === 'memory' ? { clock: { now: () => testing.now ?? Date.now() } } : {}),
    config: {
      publicUrl: env.PUBLIC_URL.replace(/\/$/, ''),
      filesUrl: (env.FILES_URL ?? env.PUBLIC_URL).replace(/\/$/, ''),
      signingSecret: env.SIGNING_SECRET,
      ...(env.SIGNING_SECRET_PREVIOUS ? { previousSigningSecret: env.SIGNING_SECRET_PREVIOUS } : {}),
      mailFrom: env.MAIL_FROM,
      ...(env.SETUP_CODE ? { setupCode: env.SETUP_CODE } : {}),
      allowPrivateFetch: env.ALLOW_PRIVATE_FETCH === 'true',
      landingPage: env.LANDING_PAGE === 'true',
    },
  });
}

type WorkerEnv = { Bindings: Env };
const coreFor = (c: Context<AppEnv<WorkerEnv>>) => makeCore(c.env, (p) => c.executionCtx.waitUntil(p));

const app = buildApp<WorkerEnv>({
  coreFor,
  realtime: (c, socket) => {
    const room = c.env.ROOM;
    if (!room) return c.json({ error: { code: 'not_found', message: 'Realtime is off on this server' } }, 404);
    // Tags let the room close this socket when the session ends or the person is removed. Set here, never taken from the client.
    const headers = new Headers({
      Upgrade: 'websocket',
      'X-Helmspace-User': socket.userId,
      'X-Helmspace-Session': socket.sessionHash,
      'X-Helmspace-Expires': String(socket.expiresAt),
    });
    return room.get(room.idFromName(socket.workspaceId)).fetch('https://realtime/connect', { headers });
  },
});

/**
 * The site's pages and share links (run_worker_first) come through here only so link previews get an absolute
 * og:image; everything else in the web app is served straight from the assets. The page differs from the file, so it
 * carries its own ETag, and ASSETS never sees the browser's validator.
 */
async function sitePage(req: Request, env: Env): Promise<Response> {
  const ask = new Headers(req.headers);
  ask.delete('If-None-Match');
  ask.delete('If-Modified-Since');
  const res = await env.ASSETS!.fetch(new Request(req, { headers: ask }));
  if (res.status !== 200 || !res.headers.get('Content-Type')?.includes('text/html')) return res;
  const headers = new Headers(res.headers);
  headers.delete('Content-Length');
  headers.delete('Last-Modified');
  const source = res.headers.get('ETag');
  const etag = source ? `W/"${source.replace(/^W\//, '').replace(/"/g, '')}-${shortHash(env.PUBLIC_URL)}"` : null;
  if (etag) headers.set('ETag', etag);
  else headers.delete('ETag');
  if (etag && req.headers.get('If-None-Match')?.split(',').some((t) => t.trim() === etag)) {
    await res.body?.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(req.method === 'HEAD' ? null : absoluteOgImage(await res.text(), env.PUBLIC_URL), { status: 200, headers });
}

/** A short, stable tag for a string (djb2), so a new PUBLIC_URL also changes the page's ETag. */
function shortHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36);
}

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const { pathname } = new URL(req.url);
    if (env.ASSETS && namesPreview(pathname) && (req.method === 'GET' || req.method === 'HEAD')) return sitePage(req, env);
    return app.fetch(req, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    await runJobs(makeCore(env, (p) => ctx.waitUntil(p)));
  },
} satisfies ExportedHandler<Env>;
