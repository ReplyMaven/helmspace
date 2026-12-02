import { join, resolve } from 'node:path';

/** Everything the Node server reads from its environment. Documented in deploy/node/.env.example. */
export interface Config {
  port: number;
  host: string;
  publicUrl: string;
  filesUrl: string;
  signingSecret: string;
  /** The signing secret being replaced, during a rotation (docs/configuration.md). */
  previousSigningSecret?: string;
  setupCode?: string;
  mailFrom: string;
  email: { driver: 'console' } | { driver: 'resend'; apiKey: string } | { driver: 'ses'; region: string; configurationSet?: string };
  databasePath: string;
  storage: { driver: 'disk'; dir: string } | { driver: 's3'; bucket: string; region: string; prefix?: string; endpoint?: string };
  /**
   * Header a trusted reverse proxy puts the client IP in; without it, the TCP peer's address. Read only on connections
   * from loopback or a private network, where the proxy is.
   */
  trustProxy?: string;
  webDir: string;
  migrationsDir: string;
  allowPrivateFetch: boolean;
  landingPage: boolean;
}

export class ConfigError extends Error {}

export function readConfig(env: NodeJS.ProcessEnv, defaults: { webDir: string; migrationsDir: string }): Config {
  const problems: string[] = [];
  const need = (name: string) => {
    const v = env[name]?.trim();
    if (!v) problems.push(`${name} is required`);
    return v ?? '';
  };
  const publicUrl = need('PUBLIC_URL').replace(/\/+$/, '');
  if (publicUrl && !/^https?:\/\/[^/]+$/.test(publicUrl)) problems.push('PUBLIC_URL must be an origin like https://helmspace.example.com (no path)');
  const signingSecret = need('SIGNING_SECRET');
  if (signingSecret && signingSecret.length < 32) problems.push('SIGNING_SECRET must be at least 32 characters (openssl rand -hex 32). To replace a shorter one without losing stored tokens, keep it as SIGNING_SECRET_PREVIOUS: see docs/configuration.md#rotating-the-signing-secret');
  const previousSigningSecret = env.SIGNING_SECRET_PREVIOUS?.trim();

  const driver = (env.EMAIL_DRIVER ?? 'console').trim();
  let email: Config['email'] = { driver: 'console' };
  if (driver === 'resend') email = { driver: 'resend', apiKey: need('RESEND_API_KEY') };
  else if (driver === 'ses') {
    const region = env.SES_REGION ?? env.AWS_REGION;
    if (!region) problems.push('EMAIL_DRIVER=ses needs SES_REGION (or AWS_REGION)');
    email = { driver: 'ses', region: region ?? '', ...(env.SES_CONFIGURATION_SET ? { configurationSet: env.SES_CONFIGURATION_SET } : {}) };
  } else if (driver !== 'console') problems.push('EMAIL_DRIVER must be ses, resend or console');
  // The console driver prints sign-in codes to the log, so anyone who can read the log could sign in as anyone. On an
  // https address that is a production server: it must be chosen on purpose, never fallen into by leaving it unset.
  if (driver === 'console' && !env.EMAIL_DRIVER && publicUrl.startsWith('https://')) {
    problems.push('Set EMAIL_DRIVER (ses or resend). The console driver prints sign-in codes to the log; set EMAIL_DRIVER=console to use it anyway');
  }
  const mailFrom = email.driver === 'console' ? env.MAIL_FROM ?? 'Helmspace <helmspace@localhost>' : need('MAIL_FROM');

  const dataDir = resolve(env.DATA_DIR ?? '/data');
  const storageDriver = (env.STORAGE ?? 'disk').trim();
  let storage: Config['storage'] = { driver: 'disk', dir: join(dataDir, 'files') };
  if (storageDriver === 's3') {
    const region = env.S3_REGION ?? env.AWS_REGION;
    if (!region) problems.push('STORAGE=s3 needs S3_REGION (or AWS_REGION)');
    storage = {
      driver: 's3', bucket: need('S3_BUCKET'), region: region ?? '',
      ...(env.S3_PREFIX ? { prefix: env.S3_PREFIX } : {}), ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    };
  } else if (storageDriver !== 'disk') problems.push('STORAGE must be disk or s3');

  if (problems.length) throw new ConfigError(`Helmspace cannot start:\n  - ${problems.join('\n  - ')}`);
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    publicUrl,
    filesUrl: (env.FILES_URL ?? publicUrl).replace(/\/+$/, ''),
    signingSecret,
    ...(previousSigningSecret ? { previousSigningSecret } : {}),
    ...(env.SETUP_CODE ? { setupCode: env.SETUP_CODE } : {}),
    mailFrom,
    email,
    databasePath: resolve(env.DATABASE_PATH ?? join(dataDir, 'helmspace.db')),
    storage,
    ...(env.TRUST_PROXY ? { trustProxy: env.TRUST_PROXY.trim().toLowerCase() } : {}),
    webDir: resolve(env.WEB_DIR ?? defaults.webDir),
    migrationsDir: resolve(env.MIGRATIONS_DIR ?? defaults.migrationsDir),
    allowPrivateFetch: env.ALLOW_PRIVATE_FETCH === 'true',
    landingPage: env.LANDING_PAGE === 'true',
  };
}
