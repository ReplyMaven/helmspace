import { createExecutionContext, env, SELF } from 'cloudflare:test';
import worker, { type Env } from '../src/index';
import { describe, expect, it } from 'vitest';
import { BASE, bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

describe('API for the web app', () => {
  it('reports the product page off unless LANDING_PAGE is set', async () => {
    expect(await ok('/api/site')).toEqual({ landing: false, publicUrl: 'https://helmspace.test' });
  });

  it('keeps a server that is not the product site out of search engines', async () => {
    expect(await (await SELF.fetch(`${BASE}/robots.txt`)).text()).toBe('User-agent: *\nDisallow: /\n');
    expect((await call('/sitemap.xml')).status).toBe(404);
  });

  it('names the link-preview image in full on the site pages and share links, and keeps them revalidatable', async () => {
    const seen: Request[] = [];
    const ASSETS = {
      fetch: async (req: Request) => {
        seen.push(req);
        return new Response('<!doctype html><title>Helmspace</title><meta property="og:image" content="/og.png">', {
          headers: { 'Content-Type': 'text/html; charset=utf-8', ETag: '"v1"', 'X-Frame-Options': 'DENY' },
        });
      },
    } as unknown as Fetcher;
    const get = (path: string, headers: HeadersInit = {}) =>
      worker.fetch(new Request(`${BASE}${path}`, { headers }), { ...(env as unknown as Env), ASSETS }, createExecutionContext());
    for (const path of ['/', '/contact-sales', '/contact-sales/', '/s/abc123']) {
      const res = await get(path);
      expect(await res.text()).toContain('<meta property="og:image" content="https://helmspace.test/og.png">');
      // The asset's own headers (the _headers rules) come along.
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    }
    // The page differs from the file, so it has its own ETag, and the browser's validator never reaches ASSETS.
    const etag = (await get('/')).headers.get('ETag')!;
    expect(etag).toMatch(/^W\/"v1-/);
    const again = await get('/', { 'If-None-Match': etag });
    expect(again.status).toBe(304);
    expect(seen.at(-1)!.headers.get('If-None-Match')).toBeNull();
    expect((await get('/', { 'If-None-Match': '"v1"' })).status).toBe(200);
  });

  it('keeps a short progress note that agents set over MCP', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Teaser video', assigneeIds: [agent.actorId] } });
    const { mustTool } = await mcpClient(ws, agent.token);
    await mustTool('update_task', { taskId: t.ref, status: 'in_progress', statusNote: 'Rendering clip 2 of 3' });
    const list = await ok(`/api/w/${ws}/tasks?status=all`, { token: owner });
    expect(list.tasks[0].statusNote).toBe('Rendering clip 2 of 3');
    await ok(`/api/w/${ws}/tasks/${t.ref}`, { method: 'PATCH', token: owner, body: { statusNote: null } });
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).statusNote).toBeNull();
    expect((await call(`/api/w/${ws}/tasks/${t.ref}`, { method: 'PATCH', token: owner, body: { statusNote: 'x'.repeat(141) } })).status).toBe(400);
  });

  it('counts unread inbox, needs attention, open tasks, schedules and per-project tasks', async () => {
    const { ws, owner } = await bootstrap();
    const project = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blog', color: '#7DD3FC' } });
    const agent = await connectAgent(ws, owner, 'Claude');
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Post', projectId: project.id, assigneeIds: [agent.actorId] } });
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Done one', status: 'done' } });
    const { mustTool } = await mcpClient(ws, agent.token);
    await mustTool('request_review', { taskId: t.ref, message: 'Ready for you' });
    await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Weekly', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0' } });
    const counts = await ok(`/api/w/${ws}/counts`, { token: owner });
    expect(counts).toEqual({ accessRequests: 0, inboxUnread: 1, inboxLatest: expect.any(Number), needsAttention: 1, openTasks: 1, schedules: 1, projects: { [project.id]: 1 } });
  });

  it('renames, recolors and archives projects and labels', async () => {
    const { ws, owner } = await bootstrap();
    const p = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blog' } });
    await ok(`/api/w/${ws}/projects/${p.id}`, { method: 'PATCH', token: owner, body: { name: 'Blog posts', color: '#C4B5FD', archived: true } });
    const projects = await ok(`/api/w/${ws}/projects`, { token: owner });
    expect(projects[0]).toMatchObject({ name: 'Blog posts', color: '#C4B5FD' });
    expect(projects[0].archived_at).not.toBeNull();
    expect((await call(`/api/w/${ws}/projects/${p.id}`, { method: 'PATCH', token: owner, body: { color: 'red' } })).status).toBe(400);
    const l = await ok(`/api/w/${ws}/labels`, { token: owner, body: { name: 'linkedin' } });
    await ok(`/api/w/${ws}/labels/${l.id}`, { method: 'PATCH', token: owner, body: { archived: true } });
    expect(await ok(`/api/w/${ws}/labels`, { token: owner })).toEqual([]);
    expect((await call(`/api/w/${ws}/labels/nope`, { method: 'PATCH', token: owner, body: { name: 'x' } })).status).toBe(404);
  });

  it('deletes a label for good: it comes off its tasks and its name is free again', async () => {
    const { ws, owner } = await bootstrap();
    const labels = `/api/w/${ws}/labels`;
    const l = await ok(labels, { token: owner, body: { name: 'linkedin', color: '#5EEAD4' } });
    const keep = await ok(labels, { token: owner, body: { name: 'blog' } });
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch post', labels: ['linkedin', 'blog'] } });
    await ok(`${labels}/${l.id}`, { method: 'DELETE', token: owner });
    expect((await ok(`${labels}?archived=true`, { token: owner })).map((x: any) => x.id)).toEqual([keep.id]);
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).labels.map((x: any) => x.name)).toEqual(['blog']);
    expect((await call(`${labels}/${l.id}`, { method: 'DELETE', token: owner })).status).toBe(404);
    await ok(labels, { token: owner, body: { name: 'LinkedIn' } });
  });

  it('changes a profile name everywhere and lists or withdraws invites', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    await ok('/api/me', { method: 'PATCH', token: owner, body: { name: 'Olivia Reyes' } });
    expect((await ok('/api/me', { token: owner })).user.name).toBe('Olivia Reyes');
    expect((await ok(`/api/w/${ws}`, { token: owner })).actors.find((a: any) => a.id === ownerActorId).name).toBe('Olivia Reyes');
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test', role: 'admin' } });
    const invites = await ok(`/api/w/${ws}/invites`, { token: owner });
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({ email: 'maya@acme.test', role: 'admin', invitedBy: 'Olivia Reyes' });
    await ok(`/api/w/${ws}/invites/${invites[0].id}`, { method: 'DELETE', token: owner });
    expect(await ok(`/api/w/${ws}/invites`, { token: owner })).toEqual([]);
    // (That a withdrawn invite no longer lets the person in is tested in review.test.ts.)
    // Members cannot see invites.
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'leo@acme.test' } });
    const leo = await signIn('leo@acme.test');
    expect((await call(`/api/w/${ws}/invites`, { token: leo })).status).toBe(403);
  });
});

describe('Editing comments', () => {
  it('people edit and delete their own comments; admins can delete anyone’s', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam Ortiz');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pricing copy' } });
    const mine = (await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: sam, body: { body: 'First pass is up.' } })).commentId as string;
    const hers = (await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: 'Thanks.' } })).commentId as string;
    const comment = async (id: string) => (await ok(`/api/w/${ws}/tasks/${task.ref}/activity`, { token: owner })).items.find((i: any) => i.comment?.id === id)?.comment;

    // An edit that adds a mention reaches that person's inbox.
    await ok(`/api/w/${ws}/comments/${mine}`, { method: 'PATCH', token: sam, body: { body: `First pass is up, @[actor:${ownerActorId}].` } });
    expect(await comment(mine)).toMatchObject({ body: `First pass is up, @[actor:${ownerActorId}].`, editedAt: expect.any(Number), deleted: false });
    expect((await ok(`/api/w/${ws}/inbox`, { token: owner })).some((i: any) => i.reason === 'mentioned' && i.comment?.id === mine)).toBe(true);

    // Someone else's comment: not to edit or delete, unless you are an admin deleting it.
    expect((await call(`/api/w/${ws}/comments/${hers}`, { method: 'PATCH', token: sam, body: { body: 'Changed' } })).status).toBe(403);
    expect((await call(`/api/w/${ws}/comments/${hers}`, { method: 'DELETE', token: sam })).status).toBe(403);
    expect((await call(`/api/w/${ws}/comments/${mine}`, { method: 'PATCH', token: sam, body: { body: '' } })).status).toBe(400);
    await ok(`/api/w/${ws}/comments/${mine}`, { method: 'DELETE', token: owner });
    expect(await comment(mine)).toMatchObject({ body: '', deleted: true });
    expect((await call(`/api/w/${ws}/comments/${mine}`, { method: 'PATCH', token: sam, body: { body: 'Back' } })).status).toBe(404);
  });
});

describe('request handling', () => {
  it('marks API responses no-store, errors included', async () => {
    const { ws, owner } = await bootstrap();
    expect((await call(`/api/w/${ws}`, { token: owner })).headers.get('Cache-Control')).toBe('no-store');
    expect((await call(`/api/w/${ws}`)).headers.get('Cache-Control')).toBe('no-store');
    expect((await call('/api/nope')).headers.get('Cache-Control')).toBe('no-store');
  });
});
