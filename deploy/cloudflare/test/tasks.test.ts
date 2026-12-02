import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok } from './helpers';

describe('setup and people', () => {
  it('creates the workspace once with the setup code', async () => {
    const { ws, owner } = await bootstrap();
    expect(ws).toBe('acme-marketing');
    const again = await call('/api/setup', { body: { setupCode: 'test-setup-code-0001', workspaceName: 'Other', email: 'x@y.test', name: 'X' } });
    expect(again.status).toBe(403);
    const me = await ok('/api/me', { token: owner });
    expect(me.workspaces[0].role).toBe('owner');
  });

  it('rejects a wrong setup code and unauthenticated calls', async () => {
    expect((await call('/api/setup', { body: { setupCode: 'nope', workspaceName: 'A', email: 'a@b.test', name: 'A' } })).status).toBe(401);
    const { ws } = await bootstrap();
    expect((await call(`/api/w/${ws}/tasks`)).status).toBe(401);
  });
});

describe('tasks', () => {
  it('creates, numbers, lists and loads tasks', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const a = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'LinkedIn carousel', priority: 2, labels: ['linkedin'], assigneeIds: [ownerActorId], criteria: ['Every claim has a quote', 'Reviewed by you'] } });
    const b = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Newsletter #48' } });
    expect(a.ref).toBe('MKT-1');
    expect(b.ref).toBe('MKT-2');
    expect(a.labels[0].name).toBe('linkedin');
    expect(a.assignees[0].id).toBe(ownerActorId);

    const list = await ok(`/api/w/${ws}/tasks`, { token: owner });
    expect(list.tasks.map((t: any) => t.ref)).toEqual(['MKT-2', 'MKT-1']);
    const mine = await ok(`/api/w/${ws}/tasks?assignee=me`, { token: owner });
    expect(mine.tasks).toHaveLength(1);

    const detail = await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner });
    expect(detail.criteria.map((c: any) => c.text)).toEqual(['Every claim has a quote', 'Reviewed by you']);
    expect(detail.createdBy.name).toBe('Olivia');

    const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pull quotes', parentTaskId: 'MKT-1' } });
    expect((await ok(`/api/w/${ws}/tasks/${a.id}`, { token: owner })).subtasks[0].id).toBe(sub.id);
  });

  it('updates status with optimistic concurrency', async () => {
    const { ws, owner } = await bootstrap();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Draft' } });
    const u = await ok(`/api/w/${ws}/tasks/${t.id}`, { method: 'PATCH', token: owner, body: { status: 'in_progress', expectedUpdatedAt: t.updatedAt } });
    expect(u.status).toBe('in_progress');
    const stale = await call(`/api/w/${ws}/tasks/${t.id}`, { method: 'PATCH', token: owner, body: { title: 'x', expectedUpdatedAt: t.updatedAt - 1 } });
    expect(stale.status).toBe(409);
    const done = await ok(`/api/w/${ws}/tasks/${t.id}`, { method: 'PATCH', token: owner, body: { status: 'done' } });
    expect(done.completedAt).toBeTypeOf('number');
    expect((await ok(`/api/w/${ws}/tasks?status=open`, { token: owner })).tasks).toHaveLength(0);
  });

  it('searches titles and descriptions', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pricing guide graphics', description: 'Five charts for the blog' } });
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Webinar recap' } });
    expect((await ok(`/api/w/${ws}/search?q=charts`, { token: owner })).map((t: any) => t.title)).toEqual(['Pricing guide graphics']);
    expect((await ok(`/api/w/${ws}/search?q=webi`, { token: owner })).map((t: any) => t.title)).toEqual(['Webinar recap']);
  });

  it('serves a change feed with increasing cursors', async () => {
    const { ws, owner } = await bootstrap();
    const bot = await mcpClient(ws, (await connectAgent(ws, owner, 'Claude')).token);
    const first = await bot.mustTool('get_updates', { since: 0 });
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'One' } });
    const next = await bot.mustTool('get_updates', { since: first.cursor });
    expect(next.events.map((e: any) => e.type)).toEqual(['task_created']);
    expect(next.cursor).toBeGreaterThan(first.cursor);
    expect((await bot.mustTool('get_updates', { since: next.cursor })).events).toHaveLength(0);
  });

  it('comments, mentions and the activity thread', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Carousel', assigneeIds: [agent.actorId] } });
    await ok(`/api/w/${ws}/tasks/${t.id}/comments`, { token: owner, body: { body: `Please shorten the cover, @[actor:${agent.actorId}]` } });
    const thread = await ok(`/api/w/${ws}/tasks/${t.id}/activity`, { token: owner });
    expect(thread.items.map((i: any) => i.type)).toEqual(['task_created', 'assigned', 'commented']);
    expect(thread.items[2].comment.body).toContain('shorten');
    const bad = await call(`/api/w/${ws}/tasks/${t.id}/comments`, { token: owner, body: { body: 'hi @[actor:nobody]' } });
    expect(bad.status).toBe(400);
  });

  it('deleting a task keeps its sub-tasks and clears its inbox items', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const parent = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch', assigneeIds: [agent.actorId] } });
    const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pull quotes', parentTaskId: parent.ref } });
    const { mustTool } = await mcpClient(ws, agent.token);
    await mustTool('add_comment', { taskId: parent.ref, body: `Ready for a look, @[actor:${ownerActorId}]` });
    expect((await ok(`/api/w/${ws}/counts`, { token: owner })).inboxUnread).toBe(1);

    await ok(`/api/w/${ws}/tasks/${parent.id}`, { method: 'DELETE', token: owner });
    expect((await ok(`/api/w/${ws}/counts`, { token: owner })).inboxUnread).toBe(0);
    expect(await ok(`/api/w/${ws}/inbox`, { token: owner })).toEqual([]);
    expect((await mustTool('get_my_work')).unread).toEqual([]);
    expect((await ok(`/api/w/${ws}/tasks/${sub.id}`, { token: owner })).parentTaskId).toBeNull();
  });
});
