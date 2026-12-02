import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BASE, bootstrap, call, ok, signIn } from './helpers';

// A real 1×1 PNG.
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

/** Sam, invited to Acme as a member: someone who can sign in. */
async function invitedSam(owner: string, ws: string) {
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
  return signIn('sam@acme.test', 'Sam');
}

const create = (token: string | undefined, body: Record<string, unknown>) => call('/api/workspaces', { ...(token ? { token } : {}), body });
const setLogo = (token: string, ws: string) => call(`/api/w/${ws}/logo`, { method: 'PUT', token, raw: PNG, headers: { 'Content-Type': 'image/png' } });

describe('More than one workspace', () => {
  it('lets anyone signed in start a workspace, which they own and only its members see', async () => {
    const { owner, ws: acme } = await bootstrap();
    const sam = await invitedSam(owner, acme);

    const res = await create(sam, { name: 'Sam’s Studio', key: 'SS' });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.slug).toBe('sam-s-studio');

    const me = await ok('/api/me', { token: sam });
    expect(me.workspaces.map((w: any) => [w.slug, w.role])).toEqual([[acme, 'member'], ['sam-s-studio', 'owner']]);
    const info = await ok('/api/w/sam-s-studio', { token: sam });
    expect(info.name).toBe('Sam’s Studio');
    expect(info.settings.key).toBe('SS');
    // It starts with a few tasks to work from, numbered with its own prefix.
    const tasks = await ok('/api/w/sam-s-studio/tasks', { token: sam });
    expect(tasks.tasks.length).toBeGreaterThan(0);
    expect(tasks.tasks.every((t: any) => t.ref.startsWith('SS-'))).toBe(true);

    // Olivia isn't in Sam's workspace, so she can't open it.
    expect((await call('/api/w/sam-s-studio', { token: owner })).status).toBe(403);
  });

  it('gives a name that is taken the next free web address', async () => {
    const { owner, ws } = await bootstrap();
    expect(ws).toBe('acme-marketing');
    expect((await create(owner, { name: 'Acme Marketing', key: 'AM' })).json.slug).toBe('acme-marketing-2');
    expect((await create(owner, { name: 'Acme Marketing', key: 'AM' })).json.slug).toBe('acme-marketing-3');
    const mine = (await ok('/api/me', { token: owner })).workspaces.map((w: any) => w.slug);
    expect(mine).toEqual(['acme-marketing', 'acme-marketing-2', 'acme-marketing-3']);
  });

  it('needs a session, a name and a prefix of 2 to 6 capital letters', async () => {
    const { owner } = await bootstrap();
    expect((await create(undefined, { name: 'Nope', key: 'NO' })).status).toBe(401);
    expect((await create(owner, { name: '  ', key: 'NO' })).status).toBe(400);
    expect((await create(owner, { name: 'Lowercase', key: 'no' })).status).toBe(400);
  });

  it('shows a logo the admins set, in the workspace and the switcher, until they remove it', async () => {
    const { owner, ws } = await bootstrap();
    expect((await ok(`/api/w/${ws}`, { token: owner })).logoUrl).toBeNull();

    const set = await setLogo(owner, ws);
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    const url = set.json.logoUrl as string;
    expect(url).toMatch(new RegExp(`^${BASE}/avatars/[\\w-]+/[\\w-]{22}\\.png$`));
    expect((await ok(`/api/w/${ws}`, { token: owner })).logoUrl).toBe(url);
    expect((await ok('/api/me', { token: owner })).workspaces[0].logoUrl).toBe(url);
    const served = await SELF.fetch(`${BASE}${new URL(url).pathname}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('Content-Type')).toBe('image/png');

    await ok(`/api/w/${ws}/logo`, { method: 'DELETE', token: owner });
    expect((await ok(`/api/w/${ws}`, { token: owner })).logoUrl).toBeNull();
    expect((await env.USER_FILES.list({ prefix: 'avatars/' })).objects).toHaveLength(0);
  });

  it('lets only admins change a logo, and only in their own workspace', async () => {
    const { owner, ws } = await bootstrap();
    const sam = await invitedSam(owner, ws);
    expect((await setLogo(sam, ws)).status).toBe(403);
    const { slug } = (await create(sam, { name: 'Studio', key: 'ST' })).json;
    expect((await setLogo(owner, slug)).status).toBe(403);
    expect((await setLogo(sam, slug)).status).toBe(200);
  });
});
