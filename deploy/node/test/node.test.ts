import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { serve } from '@hono/node-server';
import WebSocket from 'ws';
import { sql } from 'kysely';
import type { MailMessage } from '@helmspace/core';
import { createServer } from 'node:http';
import { diskBlobs, LiveHub, migrate, openSqlite, publicOnlyFetch, s3Blobs, sqliteDb } from '@helmspace/adapters-node';
import { MAX_SOCKETS_PER_USER } from '../../../packages/adapters-node/src/realtime';
import { clientIpOf, createNodeServer } from '../src/app';
import { readConfig } from '../src/config';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations/sqlite');
const HEADERS = readFileSync(join(__dirname, '../../../apps/web/public/_headers'), 'utf8');
// On plain http the session cookie has no __Host- prefix (that needs https).
const COOKIE = 'helmspace_session';
const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'helmspace-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const text = async (body: ReadableStream) => new Response(body).text();

describe('SQLite', () => {
  it('migrates once, recording each file as Wrangler does', () => {
    const db = openSqlite(join(temp(), 'h.db'));
    const files = ['0001_init.sql', '0002_runner_link.sql', '0003_runner_access.sql', '0004_runner_sessions.sql'];
    expect(migrate(db, MIGRATIONS)).toEqual(files);
    expect(migrate(db, MIGRATIONS)).toEqual([]);
    expect(db.prepare('SELECT name FROM d1_migrations').all()).toEqual(files.map((name) => ({ name })));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('runs a batch all or nothing, and names guard and unique failures', async () => {
    const raw = openSqlite(join(temp(), 'h.db'));
    migrate(raw, MIGRATIONS);
    const db = sqliteDb(raw);
    const k = db.kysely;
    const user = (id: string, email: string) => k.insertInto('users').values({ id, email, name: id, avatar_key: null, created_at: 1 }).compile();
    await db.batch([user('u1', 'a@x.co')]);
    // The guard fails, so the insert before it is undone.
    const guarded = db.batch([user('u2', 'b@x.co'), sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT (1 = 2)`.compile(k)]);
    await expect(guarded).rejects.toThrow();
    expect(db.classifyError(await guarded.catch((e) => e))).toEqual({ kind: 'guard' });
    expect(await k.selectFrom('users').select('id').execute()).toEqual([{ id: 'u1' }]);
    const dup = await db.batch([user('u3', 'a@x.co')]).catch((e) => e);
    expect(db.classifyError(dup)).toEqual({ kind: 'unique', table: 'users' });
    // Booleans bind as 1 and 0, as D1 takes them.
    expect(await sql<{ v: number }>`SELECT ${true} AS v`.execute(k)).toMatchObject({ rows: [{ v: 1 }] });
  });
});

describe('Files on disk', () => {
  it('stores, ranges, heads and deletes, with the content type kept beside the file', async () => {
    const blobs = diskBlobs(temp());
    expect(await blobs.put('tasks/t1/a.txt', 'hello world', { contentType: 'text/plain' })).toEqual({ size: 11 });
    const all = await blobs.get('tasks/t1/a.txt');
    expect(all && { size: all.size, type: all.contentType, body: await text(all.body) }).toEqual({ size: 11, type: 'text/plain', body: 'hello world' });
    const part = await blobs.get('tasks/t1/a.txt', { offset: 6, length: 5 });
    expect(part && { range: part.range, body: await text(part.body) }).toEqual({ range: { offset: 6, length: 5 }, body: 'world' });
    expect(await blobs.head('tasks/t1/a.txt')).toEqual({ size: 11, contentType: 'text/plain' });
    await blobs.delete(['tasks/t1/a.txt']);
    expect(await blobs.get('tasks/t1/a.txt')).toBeNull();
  });

  it('takes every file name the app makes: spaces, a leading dot or underscore, any language', async () => {
    const blobs = diskBlobs(temp());
    for (const key of ['w/t/a/Screen Shot 2026.png', 'w/t/b/.env', 'w/t/c/_notes.md', 'avatars/w/-x_Y.png', 'w/t/d/設計書.pdf']) {
      await blobs.put(key, 'x', { contentType: 'text/plain' });
      expect(await blobs.head(key)).toEqual({ size: 1, contentType: 'text/plain' });
    }
  });

  it('refuses keys that could leave its directory, and never keeps half an upload', async () => {
    const root = temp();
    const blobs = diskBlobs(root);
    for (const key of ['../x', 'a/../../x', '/etc/passwd', 'a//b', 'a/./b', 'a\\..\\b', 'a/b\u0000']) {
      await expect(blobs.put(key, 'x', { contentType: 'text/plain' })).rejects.toThrow('Bad storage key');
    }
    await expect(blobs.put('tasks/t1/short', 'abc', { contentType: 'text/plain', length: 10 })).rejects.toThrow('shorter');
    expect(await blobs.head('tasks/t1/short')).toBeNull();
    expect(existsSync(join(root, '..', 'x'))).toBe(false);
  });
});

describe('Files in S3', () => {
  it('signs every call, streams a stated length, reads ranges and deletes, against an S3-style server', async () => {
    const objects = new Map<string, { body: Buffer; type: string }>();
    const seen: { method: string; path: string; auth: string; length?: string }[] = [];
    const s3 = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
      seen.push({ method: req.method!, path, auth: String(req.headers.authorization ?? ''), ...(req.headers['content-length'] ? { length: String(req.headers['content-length']) } : {}) });
      const obj = objects.get(path);
      if (req.method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        objects.set(path, { body: Buffer.concat(chunks), type: String(req.headers['content-type']) });
        return res.end();
      }
      if (req.method === 'DELETE') { objects.delete(path); res.statusCode = 204; return res.end(); }
      if (!obj) { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', obj.type);
      const m = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range ?? ''));
      if (m) {
        const start = Number(m[1]); const end = m[2] ? Number(m[2]) : obj.body.length - 1;
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${obj.body.length}`);
        res.setHeader('Content-Length', String(end - start + 1));
        return res.end(req.method === 'HEAD' ? undefined : obj.body.subarray(start, end + 1));
      }
      res.setHeader('Content-Length', String(obj.body.length));
      res.end(req.method === 'HEAD' ? undefined : obj.body);
    });
    await new Promise<void>((r) => s3.listen(0, '127.0.0.1', () => r()));
    const blobs = s3Blobs({
      bucket: 'files', region: 'us-east-1', prefix: 'hs', endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`,
      credentials: async () => ({ accessKeyId: 'AKID', secretAccessKey: 'secret' }),
    });
    const key = 'w/t/a/Screen Shot.txt';
    const body = new Response('hello world').body!;
    expect(await blobs.put(key, body, { contentType: 'text/plain', length: 11 })).toEqual({ size: 11 });
    expect(seen[0]).toMatchObject({ method: 'PUT', path: '/files/hs/w/t/a/Screen Shot.txt', length: '11' });
    expect(seen[0]!.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKID\/\d{8}\/us-east-1\/s3\/aws4_request/);
    const part = await blobs.get(key, { offset: 6, length: 5 });
    expect(part && { range: part.range, size: part.size, body: await text(part.body) }).toEqual({ range: { offset: 6, length: 5 }, size: 11, body: 'world' });
    expect(await blobs.head(key)).toEqual({ size: 11, contentType: 'text/plain' });
    await blobs.delete([key]);
    expect(await blobs.get(key)).toBeNull();
    await new Promise((r) => s3.close(r));
  });
});

describe('Outbound requests', () => {
  it('refuses a public-looking name whose DNS points at a private address, and reaches a public one', async () => {
    const server = createServer((_req, res) => res.end('internal secret'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    const answers: Record<string, string> = { 'evil.example': '127.0.0.1', 'meta.example': '169.254.169.254' };
    const lookup = ((host: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) =>
      cb(null, [{ address: answers[host] ?? '127.0.0.1', family: 4 }])) as never;
    const guarded = publicOnlyFetch({ lookup });
    await expect(guarded(`http://evil.example:${port}/`)).rejects.toThrow();
    await expect(guarded('http://meta.example/latest/meta-data/')).rejects.toThrow();
    // The same server is reachable when nothing stands in the way, so the refusal above is the check, not the network.
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('internal secret');
    await new Promise((r) => server.close(r));
  });
});

describe('Live updates hub', () => {
  it('nudges a workspace’s sockets, drops expired sessions, and closes the ones signed out', async () => {
    const hub = new LiveHub();
    const log: string[] = [];
    const sock = (name: string) => ({ send: (d: string) => log.push(`${name}:${d}`), close: (code?: number) => log.push(`${name}:closed ${code}`) });
    const a = sock('a');
    const b = sock('b');
    hub.join('w1', a, { userId: 'u1', sessionHash: 's1', expiresAt: Date.now() + 60_000 });
    hub.join('w1', b, { userId: 'u2', sessionHash: 's2', expiresAt: Date.now() - 1 });
    hub.join('w2', sock('c'), { userId: 'u3', sessionHash: 's3', expiresAt: Date.now() + 60_000 });
    await hub.publish('w1', { cursor: 7 });
    expect(log).toEqual(['a:{"cursor":7}', 'b:closed 4001']);
    await hub.disconnect('w1', { userId: 'u1' });
    expect(log.at(-1)).toBe('a:closed 4001');
    expect(hub.size).toBe(1);
  });

  it('holds at most MAX_SOCKETS_PER_USER sockets per person, closing their oldest', async () => {
    const hub = new LiveHub();
    const closed: string[] = [];
    const sock = (name: string) => ({ send: () => {}, close: (code?: number) => closed.push(`${name}:${code}`) });
    const who = { userId: 'u1', sessionHash: 's1', expiresAt: Date.now() + 60_000 };
    for (let i = 0; i < MAX_SOCKETS_PER_USER; i++) hub.join(i % 2 ? 'w1' : 'w2', sock(`s${i}`), who);
    hub.join('w9', sock('other'), { ...who, userId: 'u2' });
    expect(closed).toEqual([]);
    hub.join('w1', sock('new'), who);
    expect(closed).toEqual(['s0:4008']);
    expect(hub.size).toBe(MAX_SOCKETS_PER_USER + 1);
  });
});

/** A server on temporary disk with a stand-in web app; email lands in `sent`. */
function startServer(extra: Record<string, string> = {}) {
  const data = temp();
  const web = join(data, 'web');
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Helmspace</title><meta property="og:image" content="/og.png">');
  writeFileSync(join(web, 'assets', 'app-1.js'), 'console.log(1)');
  writeFileSync(join(web, '_headers'), HEADERS);
  const cfg = readConfig({
    PUBLIC_URL: 'http://127.0.0.1:8080', SIGNING_SECRET: 'x'.repeat(40), SETUP_CODE: 'test-setup-code-0001',
    DATA_DIR: data, WEB_DIR: web, MIGRATIONS_DIR: MIGRATIONS, ...extra,
  }, { webDir: web, migrationsDir: MIGRATIONS });
  const sent: MailMessage[] = [];
  const server = createNodeServer(cfg, { sentMail: sent });
  const call = async (path: string, init: RequestInit & { session?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.session) headers.set('Cookie', `${COOKIE}=${init.session}`);
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    if (init.method && init.method !== 'GET') headers.set('Origin', cfg.publicUrl);
    return server.app.request(`${cfg.publicUrl}${path}`, { ...init, headers });
  };
  return { cfg, server, sent, call, data };
}

const sessionOf = (res: Response) => new RegExp(`${COOKIE}=(ses_[^;]+)`).exec(res.headers.get('Set-Cookie') ?? '')?.[1] ?? '';

describe('Node server, end to end', () => {
  it('sets up a workspace, signs a person in by email code, and keeps their tasks', async () => {
    const { server, sent, call } = startServer();
    const setup = await call('/api/setup', { method: 'POST', body: JSON.stringify({ setupCode: 'test-setup-code-0001', workspaceName: 'Acme Marketing', key: 'MKT', email: 'owner@acme.test', name: 'Olivia' }) });
    expect(setup.status).toBe(200);
    const { slug } = await setup.json() as { slug: string };
    const owner = sessionOf(setup);

    await call(`/api/w/${slug}/invites`, { method: 'POST', session: owner, body: JSON.stringify({ email: 'sam@acme.test' }) });
    await server.settle();
    // The invite comes from the workspace's own address.
    expect(sent.find((m) => m.to === 'sam@acme.test')?.fromLocal).toBe(slug);
    await call('/api/auth/code', { method: 'POST', body: JSON.stringify({ email: 'sam@acme.test' }) });
    await server.settle();
    const code = sent.filter((m) => m.to === 'sam@acme.test').at(-1)?.subject.match(/(\d{6})/)?.[1];
    const verify = await call('/api/auth/verify', { method: 'POST', body: JSON.stringify({ email: 'sam@acme.test', code, name: 'Sam' }) });
    expect(verify.status).toBe(200);
    const sam = sessionOf(verify);

    const task = await (await call(`/api/w/${slug}/tasks`, { method: 'POST', session: sam, body: JSON.stringify({ title: 'Scan the sitemap' }) })).json() as { ref: string };
    expect(task.ref).toMatch(/^MKT-\d+$/);
    const list = await (await call(`/api/w/${slug}/tasks?status=open`, { session: owner })).json() as { tasks: { title: string }[] };
    expect(list.tasks.map((t) => t.title)).toContain('Scan the sitemap');
    await server.jobs();
    await server.close();
  });

  it('serves the web app with its security headers, and its pages on refresh, but never a server path', async () => {
    const { server, call } = startServer();
    const page = await call('/w/acme/tasks');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>Helmspace</title>');
    expect(page.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('X-Frame-Options')).toBe('DENY');
    expect(page.headers.get('Cache-Control')).toBe('no-cache');
    const asset = await call('/assets/app-1.js');
    expect(asset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect((await call('/assets/missing.js')).status).toBe(404);
    expect((await call('/_headers')).headers.get('Content-Type')).toContain('text/html');
    // On a case-insensitive disk (macOS, Windows) these open the same file: still never served.
    for (const p of ['/_HEADERS', '/_Headers']) expect(await (await call(p)).text(), p).toContain('<title>Helmspace</title>');
    // Dot segments are resolved inside the app's own directory: this is just one of the app's pages.
    expect(await (await call('/%2e%2e/%2e%2e/etc/passwd')).text()).not.toContain('root:');
    // A server path the app does not know is a 404, never the web app's page.
    const api = await call('/api/nope');
    expect(api.status).toBe(404);
    expect(await api.text()).not.toContain('<title>');
    expect((await call('/healthz')).status).toBe(200);
    await server.close();
  });

  it('tells crawlers what to read: the product site lists its pages, any other server keeps out', async () => {
    const own = startServer();
    expect(await (await own.call('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n');
    expect((await own.call('/sitemap.xml')).status).toBe(404);
    // Link previews get the image's full address.
    expect(await (await own.call('/')).text()).toContain('<meta property="og:image" content="http://127.0.0.1:8080/og.png">');
    await own.server.close();

    const site = startServer({ LANDING_PAGE: 'true' });
    const robots = await (await site.call('/robots.txt')).text();
    expect(robots).toContain('Disallow: /w/');
    // The landing page asks /api/ whether to show itself; Google renders it with those calls.
    expect(robots).not.toContain('Disallow: /api/');
    expect(robots).toContain('Sitemap: http://127.0.0.1:8080/sitemap.xml');
    const map = await site.call('/sitemap.xml');
    expect(map.headers.get('Content-Type')).toContain('application/xml');
    expect(await map.text()).toContain('<loc>http://127.0.0.1:8080/contact-sales</loc>');
    await site.server.close();
  });

  it('only trusts a forwarded IP when told to, and never CF-Connecting-IP', () => {
    const from = (remoteAddress: string) => ({ socket: { remoteAddress } }) as never;
    const peer = from('172.18.0.2');
    expect(clientIpOf(peer, null)).toBe('172.18.0.2');
    // Without TRUST_PROXY the header is not even read; with it, the hop the proxy appended wins over what the client sent.
    expect(clientIpOf(peer, '6.6.6.6, 203.0.113.9', 'x-forwarded-for')).toBe('203.0.113.9');
    expect(clientIpOf(peer, '203.0.113.7', 'x-real-ip')).toBe('203.0.113.7');
    expect(clientIpOf(undefined, null)).toBeNull();
    // The proxy is on this machine or a private network; a connection from a public address went around it.
    for (const proxy of ['127.0.0.1', '::1', '::ffff:10.0.0.5', '192.168.1.2', 'fd00::2']) {
      expect(clientIpOf(from(proxy), '203.0.113.9', 'x-forwarded-for'), proxy).toBe('203.0.113.9');
    }
    expect(clientIpOf(from('8.8.8.8'), '203.0.113.9', 'x-forwarded-for')).toBe('8.8.8.8');
    expect(clientIpOf(from('2606:4700::1'), '203.0.113.9', 'x-real-ip')).toBe('2606:4700::1');
  });

  it('takes a file named "." or "..", which would otherwise be a path step in the store', async () => {
    const { server, call } = startServer();
    const setup = await call('/api/setup', { method: 'POST', body: JSON.stringify({ setupCode: 'test-setup-code-0001', workspaceName: 'Acme', key: 'ACM', email: 'o@acme.test', name: 'Olivia' }) });
    const { slug } = await setup.json() as { slug: string };
    const owner = sessionOf(setup);
    const task = await (await call(`/api/w/${slug}/tasks`, { method: 'POST', session: owner, body: JSON.stringify({ title: 'Odd names' }) })).json() as { id: string };
    for (const filename of ['.', '..']) {
      const up = await call(`/api/w/${slug}/uploads`, { method: 'POST', session: owner, body: JSON.stringify({ taskId: task.id, filename, contentType: 'text/plain', size: 2 }) });
      expect(up.status, filename).toBe(201);
      const { uploadUrl, attachmentId } = await up.json() as { uploadUrl: string; attachmentId: string };
      const u = new URL(uploadUrl);
      const put = await call(`${u.pathname}${u.search}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' }, body: 'hi' });
      expect(put.status, filename).toBe(200);
      const done = await call(`/api/w/${slug}/uploads/${attachmentId}/finalize`, { method: 'POST', session: owner, body: '{}' });
      expect(done.status, filename).toBe(200);
    }
    await server.close();
  });

  it('pushes a live-update nudge over a real WebSocket when a task changes, and refuses a socket without a session', async () => {
    const { server, call, cfg } = startServer();
    const setup = await call('/api/setup', { method: 'POST', body: JSON.stringify({ setupCode: 'test-setup-code-0001', workspaceName: 'Acme', key: 'ACM', email: 'o@acme.test', name: 'Olivia' }) });
    const { slug } = await setup.json() as { slug: string };
    const owner = sessionOf(setup);
    const http = serve({ fetch: server.app.fetch, port: 0, hostname: '127.0.0.1' });
    server.injectWebSocket(http);
    await new Promise((r) => http.once('listening', r));
    const port = (http.address() as AddressInfo).port;
    const url = `ws://127.0.0.1:${port}/api/w/${slug}/realtime`;

    const refused = await new Promise<number>((resolve) => {
      const s = new WebSocket(url, { headers: { Origin: cfg.publicUrl } });
      s.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      s.on('open', () => resolve(101));
    });
    expect(refused).toBe(401);

    const socket = new WebSocket(url, { headers: { Origin: cfg.publicUrl, Cookie: `${COOKIE}=${owner}` } });
    await new Promise((r, j) => { socket.once('open', r); socket.once('error', j); });
    const nudge = new Promise<string>((r) => socket.once('message', (d) => r(String(d))));
    await call(`/api/w/${slug}/tasks`, { method: 'POST', session: owner, body: JSON.stringify({ title: 'Live' }) });
    expect(JSON.parse(await nudge)).toHaveProperty('cursor');
    socket.close();
    await new Promise((r) => http.close(r));
    await server.close();
  });

  it('refuses oversized request bodies before reading them', async () => {
    const { server, call } = startServer();
    const big = JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(1024 * 1024 + 10) });
    const res = await call('/api/auth/code', { method: 'POST', body: big });
    expect(res.status).toBe(413);
    await server.close();
  });

  it('will not start without what it needs', () => {
    expect(() => readConfig({}, { webDir: '.', migrationsDir: '.' })).toThrow(/PUBLIC_URL is required[\s\S]*SIGNING_SECRET is required/);
    expect(() => readConfig({ PUBLIC_URL: 'https://h.example', SIGNING_SECRET: 'short' }, { webDir: '.', migrationsDir: '.' })).toThrow('at least 32 characters');
    expect(() => readConfig({ PUBLIC_URL: 'https://h.example', SIGNING_SECRET: 'x'.repeat(40), EMAIL_DRIVER: 'ses' }, { webDir: '.', migrationsDir: '.' })).toThrow(/SES_REGION[\s\S]*MAIL_FROM/);
    // On https, printing sign-in codes to the log must be chosen on purpose.
    expect(() => readConfig({ PUBLIC_URL: 'https://h.example', SIGNING_SECRET: 'x'.repeat(40) }, { webDir: '.', migrationsDir: '.' })).toThrow('Set EMAIL_DRIVER');
    expect(readConfig({ PUBLIC_URL: 'https://h.example', SIGNING_SECRET: 'x'.repeat(40), EMAIL_DRIVER: 'console' }, { webDir: '.', migrationsDir: '.' }).email.driver).toBe('console');
    // A rotation: the new secret, and the short one it replaces kept as the previous one.
    expect(readConfig({ PUBLIC_URL: 'https://h.example', SIGNING_SECRET: 'x'.repeat(40), SIGNING_SECRET_PREVIOUS: 'old-short-secret', EMAIL_DRIVER: 'console' }, { webDir: '.', migrationsDir: '.' }).previousSigningSecret).toBe('old-short-secret');
  });
});
