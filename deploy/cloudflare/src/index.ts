import type { Context } from 'hono';
import { Core, type Mailer, type MailMessage } from '@helmspace/core';
import { cloudflareMailer, d1Db, durableObjectRealtime, r2Blobs, type SendEmailBinding } from '@helmspace/adapters-cloudflare';
import { consoleMailer, resendMailer, sesMailer } from '@helmspace/mail';
import { buildApp, runJobs, type AppEnv } from '@helmspace/server';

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

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    await runJobs(makeCore(env, (p) => ctx.waitUntil(p)));
  },
} satisfies ExportedHandler<Env>;
