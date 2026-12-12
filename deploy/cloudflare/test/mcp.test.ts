import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok } from './helpers';

describe('MCP: agents work tasks', () => {
  it('runs the full loop: assigned, progress, raise hand, answered, done', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, {
      token: owner,
      body: { title: 'LinkedIn carousel', assigneeIds: [agent.actorId], criteria: ['Alt text on every slide'] },
    });
    const { mustTool } = await mcpClient(ws, agent.token);

    const work = await mustTool('get_my_work');
    expect(work.assigned.map((t: any) => t.ref)).toEqual(['MKT-1']);
    expect(work.unread[0].reason).toBe('assigned');

    await mustTool('update_task', { taskId: 'MKT-1', status: 'in_progress' });
    const detail = await mustTool('get_task', { taskId: 'MKT-1' });
    await mustTool('set_criterion', { taskId: 'MKT-1', criterionId: detail.criteria[0].id, met: true });
    await mustTool('add_comment', { taskId: 'MKT-1', body: 'Draft is ready.' });

    await ok(`/api/w/${ws}/tasks/${task.id}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId } });
    await mustTool('request_review', { taskId: 'MKT-1', message: 'Ready for your review.' });
    expect((await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner })).status).toBe('needs_attention');
    const ownerInbox = await ok(`/api/w/${ws}/inbox?unread=true`, { token: owner });
    expect(ownerInbox.map((i: any) => i.reason)).toContain('needs_attention');

    // The person answers with a comment: the task goes back to its previous status and the agent hears about it.
    await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: 'Shorten the cover title.' } });
    expect((await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner })).status).toBe('in_progress');
    const again = await mustTool('get_my_work');
    const reasons = again.unread.map((i: any) => i.reason);
    expect(reasons).toContain('review_answered');
    expect(again.unread.find((i: any) => i.comment)?.comment.body).toBe('Shorten the cover title.');
    await mustTool('mark_read', { all: true });
    expect((await mustTool('get_my_work')).unread).toHaveLength(0);

    // The person checks their criterion; now the agent may finish.
    const crit = (await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner })).criteria.find((c: any) => c.text === 'Reviewed by you');
    await ok(`/api/w/${ws}/tasks/${task.id}/criteria`, { token: owner, body: { criterionId: crit.id, met: true } });
    const done = await mustTool('complete_task', { taskId: 'MKT-1', summary: 'Shipped the final PDF.' });
    // On its own, an agent hands finished work back: its person is put on the task and asked to review it.
    expect(done.status).toBe('needs_attention');
    expect(done.assignees.map((a: any) => a.id)).toEqual(expect.arrayContaining([agent.actorId, ownerActorId]));
    const review = (await ok(`/api/w/${ws}/inbox?unread=true`, { token: owner })).find((i: any) => i.finished);
    expect(review).toMatchObject({ reason: 'needs_attention', comment: { body: 'Shipped the final PDF.' } });
    // The person closes it, and the agent is not woken for that.
    await mustTool('mark_read', { all: true });
    await ok(`/api/w/${ws}/tasks/${task.id}`, { method: 'PATCH', token: owner, body: { status: 'done' } });
    expect((await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner })).status).toBe('done');
    expect((await mustTool('get_my_work')).unread).toHaveLength(0);

    const thread = await mustTool('list_activity', { taskId: 'MKT-1' });
    const actors = new Set(thread.items.map((i: any) => i.actor.name));
    expect(actors).toEqual(new Set(['Olivia', 'Claude']));
  });

  it('hands finished work to its person, also when another of their agents gave it the task', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const claude = await connectAgent(ws, owner, 'Claude');
    const writer = await connectAgent(ws, owner, 'Ghostwriter', 'grokbot');
    const task = await (await mcpClient(ws, writer.token)).mustTool('create_task', { title: 'Post draft', assigneeIds: [claude.actorId] });
    const { mustTool } = await mcpClient(ws, claude.token);
    await mustTool('start_task', { taskId: task.ref });
    await mustTool('add_comment', { taskId: task.ref, body: 'Draft attached.' });
    const done = await mustTool('update_task', { taskId: task.ref, status: 'done' });
    expect(done.status).toBe('needs_attention');
    expect(done.assignees.map((a: any) => a.id)).toEqual([claude.actorId, ownerActorId]);
    // Pinged once, with the agent's latest comment as the result.
    const pings = (await ok(`/api/w/${ws}/inbox?unread=true`, { token: owner })).filter((i: any) => i.task?.ref === task.ref && i.reason === 'needs_attention');
    expect(pings).toHaveLength(1);
    expect(pings[0]).toMatchObject({ finished: true, comment: { body: 'Draft attached.' } });
    const thread = await mustTool('list_activity', { taskId: task.ref });
    expect(thread.items.find((i: any) => i.type === 'review_requested')?.payload).toMatchObject({ finished: true });
  });

  it('is idempotent for retries', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const { mustTool } = await mcpClient(ws, agent.token);
    const a = await mustTool('create_task', { title: 'Once', idempotencyKey: 'k1' });
    const b = await mustTool('create_task', { title: 'Once', idempotencyKey: 'k1' });
    expect(b.id).toBe(a.id);
    expect((await ok(`/api/w/${ws}/tasks`, { token: owner })).tasks).toHaveLength(1);
    const c1 = await mustTool('add_comment', { taskId: a.id, body: 'hi', idempotencyKey: 'c1' });
    const c2 = await mustTool('add_comment', { taskId: a.id, body: 'hi', idempotencyKey: 'c1' });
    expect(c2.commentId).toBe(c1.commentId);
  });

  it('accepts agent tokens only on MCP, and only for their own workspace', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    expect((await call(`/api/w/${ws}/tasks`, { token: agent.token })).status).toBe(401);
    const other = await call('/mcp/someone-else', { token: agent.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(other.status).toBe(401);
    expect(other.headers.get('WWW-Authenticate')).toContain('invalid_token');
  });
});
