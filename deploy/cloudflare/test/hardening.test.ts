import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { HelmspaceError, isPrivateHost, type Core } from '@helmspace/core';
import { guardedFetch } from '../../../packages/core/src/services/safe-fetch';
import { markdown } from '../../../packages/core/src/services/email-kit';
import { headerText, ipBucket } from '../../../packages/core/src/util';
import { fromFor, subjectLine } from '../../../packages/mail/src';
import { makeCore, sentMail } from '../src';
import { advance, BASE, bootstrap, ok, runScheduled, setNow, signIn, T0 } from './helpers';

/** Just enough of a Core for guardedFetch: its fetch, and private addresses refused. */
const fakeCore = (f: typeof fetch) => ({ ports: { fetch: f, config: { allowPrivateFetch: false } } }) as unknown as Core;
const PUBLIC = 'https://files.example.com/a.bin';

/** A body that never ends on its own and counts how often it was cancelled. */
function endless() {
  const state = { cancelled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull: (c) => c.enqueue(new Uint8Array(16)),
    cancel: () => { state.cancelled++; },
  });
  return { body, state };
}

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as HelmspaceError);

describe('guarded fetch', () => {
  it('reads a body in full whatever its Content-Length claimed', async () => {
    // 3 MiB in 64 KiB pieces: past the 1 MiB it starts with, so the buffer grows.
    const size = 3 * 1024 * 1024;
    const chunk = new Uint8Array(64 * 1024).fill(7);
    const f = (async () => {
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull: (c) => {
          if (sent >= size) return c.close();
          c.enqueue(chunk.slice());
          sent += chunk.byteLength;
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) } });
    }) as typeof fetch;
    const got = await guardedFetch(fakeCore(f), PUBLIC, 25 * 1024 * 1024);
    expect(got.bytes.byteLength).toBe(size);
    expect(got.bytes[size - 1]).toBe(7);
  });

  it('cancels the body of a failed or oversized response instead of leaving it open', async () => {
    const failed = endless();
    const e1 = await refusal(guardedFetch(fakeCore((async () => new Response(failed.body, { status: 500 })) as typeof fetch), PUBLIC, 1024));
    expect(e1?.status).toBe(400);
    expect(failed.state.cancelled).toBe(1);

    const big = endless();
    const f = (async () => new Response(big.body, { headers: { 'Content-Length': String(10 * 1024 * 1024) } })) as typeof fetch;
    const e2 = await refusal(guardedFetch(fakeCore(f), PUBLIC, 1024));
    expect(e2?.status).toBe(413);
    expect(big.state.cancelled).toBe(1);
  });

  it('answers a redirect to a malformed address with a 400, not a crash', async () => {
    const f = (async () => new Response(null, { status: 302, headers: { Location: 'http://[oops/' } })) as typeof fetch;
    const e = await refusal(guardedFetch(fakeCore(f), PUBLIC, 1024));
    expect(e).toBeInstanceOf(HelmspaceError);
    expect(e?.status).toBe(400);
  });

  it('gives the whole redirect chain one deadline, not a fresh one per hop', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return url.endsWith('/3') ? new Response('done') : new Response(null, { status: 302, headers: { Location: `/${Number(url.at(-1)) + 1}` } });
    }) as typeof fetch;
    const got = await guardedFetch(fakeCore(f), 'https://files.example.com/0', 1024);
    expect(new TextDecoder().decode(got.bytes)).toBe('done');
    expect(signals).toHaveLength(4);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(new Set(signals).size).toBe(1);
  });
});

describe('private hosts', () => {
  it('refuses the special-purpose IPv6 blocks and malformed names', () => {
    const blocked = [
      '[::ffff:0:808:808]', '[::ffff:0:7f00:1]', '[fec0::1]', '[feff::1]', '[100::1]', '[100::ffff:1:2:3]', '[2001::1]', '[2001:2::1]',
      '[2001:1ff:ffff::1]', 'a..example.com', '.example.com', 'localhost..', 'printer.local...',
    ];
    const allowed = ['example.com..', '[2001:200::1]', '[2001:4860:4860::8888]', '[101::1]', '[100:0:0:1::1]'];
    for (const h of blocked) expect(isPrivateHost(h), h).toBe(true);
    for (const h of allowed) expect(isPrivateHost(h), h).toBe(false);
  });
});

describe('file names and HTML files', () => {
  /** Upload `text` as `filename` the way the app does: ask for a link, PUT the bytes, finalize. */
  async function upload(ws: string, owner: string, taskId: string, filename: string, contentType: string, text: string) {
    const up = await ok(`/api/w/${ws}/uploads`, { token: owner, body: { taskId, filename, contentType, size: text.length } });
    const u = new URL(up.uploadUrl);
    const put = await SELF.fetch(`${BASE}${u.pathname}${u.search}`, { method: 'PUT', headers: { 'Content-Type': contentType, 'Content-Length': String(text.length) }, body: text });
    expect(put.status).toBe(200);
    return ok(`/api/w/${ws}/uploads/${up.attachmentId}/finalize`, { token: owner, body: {} });
  }

  it('never makes ".", ".." or a blank name the last part of a storage key', async () => {
    const { ws, owner } = await bootstrap();
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Odd names' } });
    for (const name of ['.', '..', '   ', '‮..']) {
      const att = await upload(ws, owner, task.id, name, 'text/plain', 'x');
      const row = await env.DB.prepare('SELECT blob_key FROM attachments WHERE id = ?').bind(att.id).first<{ blob_key: string }>();
      expect(row!.blob_key, JSON.stringify(name)).toMatch(/\/file$/);
    }
  });

  it('serves an HTML file uncached and varying on Sec-Fetch-Dest, so the framed page never comes back top-level', async () => {
    const { ws, owner } = await bootstrap();
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Page' } });
    const att = await upload(ws, owner, task.id, 'page.html', 'text/html', '<h1>Hi</h1>');
    const u = new URL(att.url);
    const framed = await SELF.fetch(`${BASE}${u.pathname}${u.search}`, { headers: { 'Sec-Fetch-Dest': 'iframe' } });
    const page = await SELF.fetch(`${BASE}${u.pathname}${u.search}`, { headers: { 'Sec-Fetch-Dest': 'document' } });
    expect(framed.headers.get('Content-Type')).toContain('text/html');
    expect(page.headers.get('Content-Type')).toContain('text/plain');
    for (const res of [framed, page]) {
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('Vary')).toContain('Sec-Fetch-Dest');
      await res.body?.cancel();
    }
    // Other files keep their hour of caching.
    const txt = await upload(ws, owner, task.id, 'notes.txt', 'text/plain', 'hello');
    const t = new URL(txt.url);
    const res = await SELF.fetch(`${BASE}${t.pathname}${t.search}`);
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=3600');
    await res.body?.cancel();
  });
});

describe('email text', () => {
  it('drops a mention placeholder someone typed instead of failing on it', () => {
    const m = markdown('look \u00019\u0001 here, @[actor:a] and \u0001', { names: () => 'Aki', max: 1000 });
    expect(m.html).toContain('@Aki');
    expect(m.html).not.toContain('\u0001');
    // The marker goes; what was typed around it stays as text.
    expect(m.text).toBe('look 9 here, @Aki and');
  });

  it('never puts a link inside a link', () => {
    const m = markdown('[see https://a.example](https://b.example) or https://c.example', { names: () => 'Aki', max: 1000 });
    expect(m.html.match(/<a /g)).toHaveLength(2);
    expect(m.html).not.toMatch(/<a [^>]*>[^<]*<a /);
    expect(m.html).toContain('href="https://b.example"');
    expect(m.html).toContain('href="https://c.example"');
  });

  it('keeps control characters out of subjects and sender names', () => {
    expect(fromFor('Helmspace <hi@x.co>', 'Eve\r\nBcc: x@y.z\u0007\u0000')).toBe('"EveBcc: x@y.z via Helmspace" <hi@x.co>');
    expect(subjectLine('a\r\nb\u0000\u007fc\t')).toBe('a b c');
    expect(headerText('Sam\nOrtiz finished MKT-1')).toBe('Sam Ortiz finished MKT-1');
  });

  it('a crafted comment still emails, and never costs the person their other emails', async () => {
    setNow(T0);
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam');
    const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
    sentMail.length = 0;
    const assigned = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Assigned', assigneeIds: [samActorId] } });
    const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Mentioned' } });
    await ok(`/api/w/${ws}/tasks/${other.id}/comments`, { token: owner, body: { body: `@[actor:${samActorId}] look \u00017\u0001 here` } });
    advance(6 * 60_000);
    await runScheduled();
    const subjects = sentMail.filter((m) => m.to === 'sam@acme.test').map((m) => m.subject).sort();
    expect(subjects).toEqual([`Olivia assigned you ${assigned.ref}`, `Olivia mentioned you on ${other.ref}`].sort());
    expect(sentMail.some((m) => m.html.includes('\u0001'))).toBe(false);
  });
});

describe('client IP buckets', () => {
  it('reads an IPv4-mapped address the same written in hex or dotted', () => {
    expect(ipBucket('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(ipBucket('::FFFF:CB00:7109')).toBe('203.0.113.9');
    expect(ipBucket('0:0:0:0:0:ffff:cb00:7109')).toBe('203.0.113.9');
    expect(ipBucket('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(ipBucket('2001:db8:1:2::5')).toBe('2001:db8:1:2::/64');
  });
});

describe('Worker config', () => {
  it('refuses a signing secret shorter than 32 characters, as Node does', () => {
    expect(() => makeCore({ ...env, SIGNING_SECRET: 'too-short-for-a-key' })).toThrow('at least 32 characters');
    expect(() => makeCore({ ...env, SIGNING_SECRET: 'x'.repeat(32) })).not.toThrow();
  });
});
