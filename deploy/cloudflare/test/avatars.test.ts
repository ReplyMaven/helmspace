import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BASE, bootstrap, call, connectAgent, ok } from './helpers';

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? Array.from(p, (ch) => ch.charCodeAt(0)) : p)));
// A real 1×1 PNG; for WebP and JPEG only the signature matters to the server.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const WEBP = bytes('RIFF', [0x1a, 0, 0, 0], 'WEBPVP8L', [0x0d, 0, 0, 0, 0x2f, 0, 0, 0, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0]);
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], 'JFIF', [0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);

const upload = (token: string | undefined, body: BodyInit, type: string, headers: Record<string, string> = {}) =>
  call('/api/me/avatar', { method: 'PUT', ...(token ? { token } : {}), raw: body, headers: { 'Content-Type': type, ...headers } });

/** Fetches a photo URL as a browser would: no cookie. */
const fetchPhoto = (url: string) => SELF.fetch(`${BASE}${new URL(url).pathname}`);
const stored = async () => (await env.USER_FILES.list({ prefix: 'avatars/' })).objects.map((o) => o.key);

describe('profile photos', () => {
  it('stores a photo, serves it by its key, replaces it and removes it', async () => {
    const { owner } = await bootstrap();
    const me = await ok('/api/me', { token: owner });
    expect(me.user.avatarUrl).toBeNull();

    const first = await upload(owner, PNG, 'image/png');
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const url = first.json.avatarUrl as string;
    expect(url).toMatch(new RegExp(`^${BASE}/avatars/${me.user.id}/[\\w-]{22}\\.png$`));
    expect((await ok('/api/me', { token: owner })).user.avatarUrl).toBe(url);

    const res = await fetchPhoto(url);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Content-Length')).toBe(String(PNG.byteLength));
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toContain('sandbox');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(res.headers.get('Set-Cookie')).toBeNull();

    // Photos live in their own bucket, never with task files.
    expect(await stored()).toEqual([new URL(url).pathname.slice(1)]);
    expect((await env.FILES.list()).objects).toHaveLength(0);

    const second = await upload(owner, WEBP, 'image/webp');
    expect(second.status, JSON.stringify(second.json)).toBe(200);
    const next = second.json.avatarUrl as string;
    expect(next).toMatch(/\.webp$/);
    expect(next).not.toBe(url);
    expect((await fetchPhoto(url)).status).toBe(404);
    const served = await fetchPhoto(next);
    expect(served.headers.get('Content-Type')).toBe('image/webp');
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(WEBP);
    expect(await stored()).toEqual([new URL(next).pathname.slice(1)]);

    const third = await upload(owner, JPEG, 'image/jpeg');
    expect(third.json.avatarUrl).toMatch(/\.jpg$/);
    expect((await fetchPhoto(third.json.avatarUrl)).headers.get('Content-Type')).toBe('image/jpeg');
    expect(await stored()).toHaveLength(1);

    // Removing it clears the profile and the stored object; removing again is fine.
    expect((await call('/api/me/avatar', { method: 'DELETE', token: owner })).status).toBe(200);
    expect((await ok('/api/me', { token: owner })).user.avatarUrl).toBeNull();
    expect((await fetchPhoto(third.json.avatarUrl)).status).toBe(404);
    expect(await stored()).toEqual([]);
    expect((await call('/api/me/avatar', { method: 'DELETE', token: owner })).status).toBe(200);
  });

  it('refuses anything but a PNG, JPEG or WebP image up to 2 MB', async () => {
    const { owner } = await bootstrap();
    expect((await upload(undefined, PNG, 'image/png')).status).toBe(401);
    expect((await upload(owner, PNG, 'image/png', { Origin: 'https://evil.test' })).status).toBe(403);
    expect((await upload(owner, '<script>alert(1)</script>', 'text/html')).status).toBe(400);
    expect((await upload(owner, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'image/svg+xml')).status).toBe(400);
    // The declared type has to match the bytes.
    expect((await upload(owner, '<html><script>alert(1)</script></html>', 'image/png')).status).toBe(400);
    expect((await upload(owner, bytes('GIF89a', [1, 0, 1, 0, 0, 0, 0]), 'image/png')).status).toBe(400);
    expect((await upload(owner, PNG, 'image/jpeg')).status).toBe(400);
    expect((await upload(owner, bytes('RIFF', [0, 0, 0, 0], 'WAVEfmt '), 'image/webp')).status).toBe(400);

    const big = new Uint8Array(2 * 1024 * 1024 + 1);
    big.set(PNG);
    const tooBig = await upload(owner, big, 'image/png');
    expect(tooBig.status).toBe(413);
    expect(tooBig.json.error.code).toBe('too_large');
    // Without a Content-Length the body is still cut off at the limit.
    const chunk = new Uint8Array(512 * 1024);
    chunk.set(PNG);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 5) c.enqueue(chunk.slice());
        else c.close();
      },
    });
    const streamed = await SELF.fetch(`${BASE}/api/me/avatar`, {
      method: 'PUT', body: stream, headers: { 'Content-Type': 'image/png', Cookie: `__Host-helmspace_session=${owner}` },
      // @ts-expect-error workerd needs this for a stream body
      duplex: 'half',
    });
    expect(streamed.status).toBe(413);

    expect(await stored()).toEqual([]);
    expect((await ok('/api/me', { token: owner })).user.avatarUrl).toBeNull();
  });

  it('puts the photo on every person a workspace shows, and none on agents', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const before = await ok(`/api/w/${ws}`, { token: owner });
    expect(before.you.avatarUrl).toBeNull();
    expect(before.actors.find((a: any) => a.id === ownerActorId).avatarUrl).toBeNull();

    const { avatarUrl } = (await upload(owner, PNG, 'image/png')).json;
    const info = await ok(`/api/w/${ws}`, { token: owner });
    expect(info.you.avatarUrl).toBe(avatarUrl);
    expect(info.actors.find((a: any) => a.id === ownerActorId).avatarUrl).toBe(avatarUrl);
    const agentRef = info.actors.find((a: any) => a.id === agent.actorId);
    expect(agentRef.kind).toBe('agent');
    expect('avatarUrl' in agentRef).toBe(false);

    const actors = await ok(`/api/w/${ws}/actors`, { token: owner });
    expect(actors.find((a: any) => a.id === ownerActorId).avatarUrl).toBe(avatarUrl);
    expect('avatarUrl' in actors.find((a: any) => a.id === agent.actorId)).toBe(false);
    const members = await ok(`/api/w/${ws}/members`, { token: owner });
    expect(members[0].avatarUrl).toBe(avatarUrl);
    expect('avatar_key' in members[0]).toBe(false);

    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch post', assigneeIds: [ownerActorId, agent.actorId] } });
    const detail = await ok(`/api/w/${ws}/tasks/${task.id}`, { token: owner });
    expect(detail.assignees.find((a: any) => a.id === ownerActorId).avatarUrl).toBe(avatarUrl);
    expect(detail.createdBy.avatarUrl).toBe(avatarUrl);
    const list = await ok(`/api/w/${ws}/tasks`, { token: owner });
    expect(list.tasks[0].assignees.find((a: any) => a.id === ownerActorId).avatarUrl).toBe(avatarUrl);
    const activity = await ok(`/api/w/${ws}/tasks/${task.id}/activity`, { token: owner });
    expect(activity.items.find((i: any) => i.actor?.id === ownerActorId).actor.avatarUrl).toBe(avatarUrl);

    await call('/api/me/avatar', { method: 'DELETE', token: owner });
    expect((await ok(`/api/w/${ws}`, { token: owner })).actors.find((a: any) => a.id === ownerActorId).avatarUrl).toBeNull();
  });
});
