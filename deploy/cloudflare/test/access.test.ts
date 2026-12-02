import { describe, expect, it } from 'vitest';
import { sentMail } from '../src';
import { BASE, call, ok, sessionFrom, settle, signIn } from './helpers';

const SETUP = { setupCode: 'test-setup-code-0001', workspaceName: 'Acme', key: 'ACM', email: 'owner@acme.test', name: 'Olivia' };

async function setupWith(extra: Record<string, unknown> = {}) {
  const res = await call('/api/setup', { body: { ...SETUP, ...extra } });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return { owner: sessionFrom(res.headers), ws: res.json.slug as string };
}

/** Mail sent to `to` that links to `path`, once the mail the Worker deferred has gone out. */
async function mailLinking(to: string, path: string) {
  await settle();
  return sentMail.filter((m) => m.to === to && m.text.includes(`${BASE}${path}`));
}

/** Whether any mail went to `to`, once the mail the Worker deferred has gone out. */
async function mailedTo(to: string) {
  await settle();
  return sentMail.some((m) => m.to === to);
}

describe('access requests from an allowed email domain', () => {
  it('never allows a public mail provider, from setup or from settings', async () => {
    const { owner, ws } = await setupWith({ email: 'owner@gmail.com', allowDomainRequests: true });
    expect((await ok(`/api/w/${ws}`, { token: owner })).settings.accessDomains).toEqual([]);
    for (const accessDomains of [['gmail.com'], ['not a domain'], ['x'.repeat(300) + '.com']]) {
      const res = await call(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { accessDomains } });
      expect(res.status, JSON.stringify(accessDomains)).toBe(400);
    }
    // Unknown settings and wrong types are refused too.
    expect((await call(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { openSignups: 'yes' } })).status).toBe(400);
    expect((await call(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { superuser: true } })).status).toBe(400);
    // A leading @ and duplicates are cleaned up.
    const saved = await ok(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { accessDomains: ['@Acme.test', 'acme.test', 'partner.test'] } });
    expect(saved.accessDomains).toEqual(['acme.test', 'partner.test']);
  });

  it('sends codes only to allowed domains; a new person waits for approval, then joins', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    // Setup allows the owner's own domain.
    expect((await ok(`/api/w/${ws}`, { token: owner })).settings.accessDomains).toEqual(['acme.test']);
    await ok('/api/auth/code', { body: { email: 'mallory@elsewhere.test' } });
    expect(await mailedTo('mallory@elsewhere.test')).toBe(false);

    const maya = await signIn('maya@acme.test', 'Maya');
    const me = await ok('/api/me', { token: maya });
    expect(me.workspaces).toEqual([]);
    expect(me.requests).toMatchObject([{ workspaceName: 'Acme', status: 'pending' }]);
    expect((await call(`/api/w/${ws}`, { token: maya })).status).toBe(403);
    // The owner is mailed a link to the request.
    expect(await mailLinking('owner@acme.test', `/w/${ws}/settings/members`)).toHaveLength(1);

    expect((await ok(`/api/w/${ws}/counts`, { token: owner })).accessRequests).toBe(1);
    const [req] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    expect(req).toMatchObject({ email: 'maya@acme.test', name: 'Maya' });
    // Signing in again does not add a second request, or mail the owner again.
    await signIn('maya@acme.test');
    expect(await ok(`/api/w/${ws}/access-requests`, { token: owner })).toHaveLength(1);
    expect(await mailLinking('owner@acme.test', `/w/${ws}/settings/members`)).toHaveLength(1);

    await ok(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'approve' } });
    // Maya is mailed a link to the workspace.
    expect(await mailLinking('maya@acme.test', `/w/${ws}`)).toHaveLength(1);
    expect((await ok('/api/me', { token: maya })).workspaces).toMatchObject([{ slug: ws, role: 'member' }]);
    expect((await ok('/api/me', { token: maya })).requests).toEqual([]);
    expect((await ok(`/api/w/${ws}/members`, { token: owner })).map((m: any) => m.email)).toContain('maya@acme.test');
    expect((await ok(`/api/w/${ws}/counts`, { token: owner })).accessRequests).toBe(0);
    // Already decided.
    expect((await call(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'decline' } })).status).toBe(404);
  });

  it('only owners and admins see and decide requests', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    await signIn('maya@acme.test');
    const [req] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    await ok(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'approve' } });
    const maya = await signIn('maya@acme.test');
    await signIn('sam@acme.test');
    expect((await call(`/api/w/${ws}/access-requests`, { token: maya })).status).toBe(403);
    const [sam] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    expect((await call(`/api/w/${ws}/access-requests/${sam.id}`, { token: maya, body: { decision: 'approve' } })).status).toBe(403);
    expect((await ok(`/api/w/${ws}/counts`, { token: maya })).accessRequests).toBe(0);
    // A pending person cannot decide their own request either.
    const samSession = await signIn('sam@acme.test');
    expect((await call(`/api/w/${ws}/access-requests/${sam.id}`, { token: samSession, body: { decision: 'approve' } })).status).toBe(403);
  });

  it('a declined request stays declined until someone invites the person', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    await signIn('sam@acme.test');
    const [req] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    await ok(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'decline' } });
    const sam = await signIn('sam@acme.test');
    expect((await ok('/api/me', { token: sam })).requests).toMatchObject([{ status: 'declined' }]);
    expect(await ok(`/api/w/${ws}/access-requests`, { token: owner })).toEqual([]);
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const again = await signIn('sam@acme.test');
    expect((await ok('/api/me', { token: again })).workspaces).toHaveLength(1);
  });

  it('removing the domain stops new codes and requests', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    await ok(`/api/w/${ws}/settings`, { method: 'PATCH', token: owner, body: { accessDomains: [] } });
    await ok('/api/auth/code', { body: { email: 'new@acme.test' } });
    expect(await mailedTo('new@acme.test')).toBe(false);
    expect(await ok(`/api/w/${ws}/access-requests`, { token: owner })).toEqual([]);
  });

  it('someone removed later must ask again, and comes back as the same person', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    await signIn('maya@acme.test', 'Maya');
    let [req] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    await ok(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'approve' } });
    const before = (await ok(`/api/w/${ws}/members`, { token: owner })).find((m: any) => m.email === 'maya@acme.test');
    await ok(`/api/w/${ws}/members/${before.id}`, { method: 'DELETE', token: owner });

    const maya = await signIn('maya@acme.test');
    expect((await ok('/api/me', { token: maya })).workspaces).toEqual([]);
    [req] = await ok(`/api/w/${ws}/access-requests`, { token: owner });
    expect(req.email).toBe('maya@acme.test');
    await ok(`/api/w/${ws}/access-requests/${req.id}`, { token: owner, body: { decision: 'approve', role: 'admin' } });
    const after = (await ok(`/api/w/${ws}/members`, { token: owner })).find((m: any) => m.email === 'maya@acme.test');
    expect(after).toMatchObject({ actorId: before.actorId, role: 'admin' });
  });

  it('an invite for someone with a pending request takes them in and clears the request', async () => {
    const { owner, ws } = await setupWith({ allowDomainRequests: true });
    await signIn('sam@acme.test');
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test');
    expect((await ok('/api/me', { token: sam })).workspaces).toHaveLength(1);
    expect((await ok('/api/me', { token: sam })).requests).toEqual([]);
    expect(await ok(`/api/w/${ws}/access-requests`, { token: owner })).toEqual([]);
  });
});
