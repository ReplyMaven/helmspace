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
    const { mustTool, tool } = await mcpClient(ws, agent.token);

    const work = await mustTool('get_my_work');
    expect(work.assigned.map((t: any) => t.ref)).toEqual(['MKT-1']);
    expect(work.unread[0].reason).toBe('assigned');

    await mustTool('update_task', { taskId: 'MKT-1', status: 'in_progress' });
    const detail = await mustTool('get_task', { taskId: 'MKT-1' });
    await mustTool('set_criterion', { taskId: 'MKT-1', criterionId: detail.criteria[0].id, met: true });
    await mustTool('add_comment', { taskId: 'MKT-1', body: 'Draft is ready.' });

    // A person-owned criterion blocks the agent from closing the task on its own.
    await ok(`/api/w/${ws}/tasks/${task.id}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId } });
    const blocked = await tool('complete_task', { taskId: 'MKT-1' });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toContain('review_required');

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
    expect(done.status).toBe('done');

    const thread = await mustTool('list_activity', { taskId: 'MKT-1' });
    const actors = new Set(thread.items.map((i: any) => i.actor.name));
    expect(actors).toEqual(new Set(['Olivia', 'Claude']));
  });

  it('enforces agent permissions', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Research desk', 'grokbot');
    const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Not yours', assigneeIds: [ownerActorId] } });
    const { tool, mustTool } = await mcpClient(ws, agent.token);
    const edit = await tool('update_task', { taskId: other.id, title: 'Hijacked' });
    expect(edit.text).toContain('forbidden');
    const unassign = await tool('unassign_task', { taskId: other.id, actorIds: [ownerActorId] });
    expect(unassign.text).toContain('forbidden');
    const schedule = await tool('create_schedule', { title: 'x', rrule: 'FREQ=DAILY' });
    expect(schedule.text).toContain('schedules:write');
    // Agents can create work and assign people.
    const t = await mustTool('create_task', { title: 'Follow-up: social cut-downs', assigneeIds: [ownerActorId] });
    expect(t.assignees.map((a: any) => a.id)).toEqual([ownerActorId]);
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

  it('stops working the moment an agent is revoked or its approver leaves', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    await ok(`/api/w/${ws}/agents/${agent.agentId}`, { method: 'DELETE', token: owner });
    const res = await call(`/mcp/${ws}`, { token: agent.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status).toBe(401);
    expect((await call(`/mcp/${ws}`, { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).headers.get('WWW-Authenticate')).toContain('resource_metadata');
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
