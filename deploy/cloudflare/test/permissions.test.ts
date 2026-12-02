import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

/** A workspace with one agent and a task a person created and did not give the agent. */
async function setup() {
  const { ws, owner, ownerActorId } = await bootstrap();
  const agent = await connectAgent(ws, owner, 'Claude');
  const other = await connectAgent(ws, owner, 'Research desk', 'grokbot');
  const mcp = await mcpClient(ws, agent.token);
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pricing page copy', assigneeIds: [ownerActorId] } });
  return { ws, owner, ownerActorId, agent, other, mcp, task };
}

describe('agent permissions', () => {
  it('cannot pull itself into a task it was not given, take people off it, edit it or close it', async () => {
    const { mcp, task, ownerActorId } = await setup();
    const assign = await mcp.tool('assign_task', { taskId: task.ref, actorIds: ['me'] });
    expect(assign.isError).toBe(true);
    expect(assign.text).toMatch(/created or are assigned to/);
    const unassign = await mcp.tool('unassign_task', { taskId: task.ref, actorIds: [ownerActorId] });
    expect(unassign.isError).toBe(true);
    expect(unassign.text).toMatch(/^forbidden: Agents can only unassign themselves/);
    for (const r of [await mcp.tool('update_task', { taskId: task.ref, title: 'Hijacked' }), await mcp.tool('complete_task', { taskId: task.ref })]) {
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^forbidden: Agents can only change tasks they created or are assigned to/);
    }
  });

  it('can add people and other agents to tasks it works on', async () => {
    const { ws, owner, ownerActorId, agent, other, mcp } = await setup();
    const mine = await mcp.mustTool('create_task', { title: 'Carousel', assigneeIds: ['me'] });
    await mcp.mustTool('assign_task', { taskId: mine.ref, actorIds: [other.actorId, ownerActorId] });
    const t = await ok(`/api/w/${ws}/tasks/${mine.ref}`, { token: owner });
    expect(t.assignees.map((a: any) => a.id).sort()).toEqual([agent.actorId, other.actorId, ownerActorId].sort());
  });

  it('cannot take over, tick, reword or close past a criterion owned by a person', async () => {
    const { ws, owner, ownerActorId, agent, mcp } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'LinkedIn carousel', assigneeIds: [agent.actorId] } });
    const crit = await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId: 'me' } });
    const c = crit[0];
    expect(c.ownerActorId).toBe(ownerActorId);
    // Take it over, then tick it: refused at the first step.
    const takeover = await mcp.tool('set_criterion', { taskId: t.ref, criterionId: c.id, ownerActorId: agent.actorId });
    expect(takeover.isError).toBe(true);
    expect((await mcp.tool('set_criterion', { taskId: t.ref, criterionId: c.id, met: true })).isError).toBe(true);
    expect((await mcp.tool('set_criterion', { taskId: t.ref, criterionId: c.id, text: 'Looks fine' })).isError).toBe(true);
    // Closing either way needs a person.
    for (const tool of [['complete_task', {}], ['update_task', { status: 'done' }], ['update_task', { status: 'canceled' }]] as const) {
      const r = await mcp.tool(tool[0], { taskId: t.ref, ...tool[1] });
      expect(r.isError, tool.join(' ')).toBe(true);
      expect(r.text).toMatch(/request_review/);
    }
    // Adding a person's criterion that is already met is refused too.
    expect((await mcp.tool('set_criterion', { taskId: t.ref, text: 'Approved by legal', ownerActorId, met: true })).isError).toBe(true);
    // Asking for a person's check is fine.
    await mcp.mustTool('set_criterion', { taskId: t.ref, text: 'Approved by legal', ownerActorId });
    // Once the person ticks theirs, the agent can close.
    const after = await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner });
    for (const x of after.criteria) await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { criterionId: x.id, met: true } });
    await mcp.mustTool('complete_task', { taskId: t.ref });
  });

  it('meets unowned criteria itself and then closes the task', async () => {
    const { ws, owner, agent, mcp } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Alt text', assigneeIds: [agent.actorId], criteria: ['Alt text on every slide'] } });
    const c = (await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria[0];
    await mcp.mustTool('set_criterion', { taskId: t.ref, criterionId: c.id, met: true });
    expect((await mcp.tool('set_criterion', { taskId: t.ref, criterionId: c.id, remove: true })).isError).toBe(true);
    await mcp.mustTool('complete_task', { taskId: t.ref });
  });

  it('checks criterion owners and ignores a retried add', async () => {
    const { ws, owner, ownerActorId, agent, mcp } = await setup();
    const t = await mcp.mustTool('create_task', { title: 'Brief', assigneeIds: ['me'] });
    const bad = await mcp.tool('set_criterion', { taskId: t.ref, text: 'x', ownerActorId: 'not-an-actor' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Unknown owner/);
    await mcp.mustTool('set_criterion', { taskId: t.ref, text: 'Sources cited', ownerActorId: 'me', idempotencyKey: 'k1' });
    await mcp.mustTool('set_criterion', { taskId: t.ref, text: 'Sources cited', ownerActorId: 'me', idempotencyKey: 'k1' });
    const criteria = (await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria;
    expect(criteria).toHaveLength(1);
    expect(criteria[0].ownerActorId).toBe(agent.actorId);
    // People can change who checks it.
    await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { criterionId: criteria[0].id, ownerActorId } });
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria[0].ownerActorId).toBe(ownerActorId);
  });

  it('does not assign people who left the workspace', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test');
    const mayaActor = (await ok(`/api/w/${ws}`, { token: maya })).you.actorId;
    const members = await ok(`/api/w/${ws}/members`, { token: owner });
    await ok(`/api/w/${ws}/members/${members.find((m: any) => m.email === 'maya@acme.test').id}`, { method: 'DELETE', token: owner });
    const res = await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'X', assigneeIds: [mayaActor] } });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toMatch(/inactive assignee/);
  });
});
