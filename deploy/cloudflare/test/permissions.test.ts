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
  it('changes any task its person can see, as its person could: assign, edit, close and archive it', async () => {
    const { ws, owner, ownerActorId, agent, mcp, task } = await setup();
    await mcp.mustTool('assign_task', { taskId: task.ref, actorIds: ['me'] });
    await mcp.mustTool('unassign_task', { taskId: task.ref, actorIds: [ownerActorId] });
    await mcp.mustTool('update_task', { taskId: task.ref, title: 'Pricing page copy, v2' });
    await mcp.mustTool('complete_task', { taskId: task.ref });
    const t = await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner });
    expect(t).toMatchObject({ title: 'Pricing page copy, v2', status: 'done' });
    expect(t.assignees.map((a: any) => a.id)).toEqual([agent.actorId]);
    // A task it was never on, made by a person.
    const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Old launch notes' } });
    await mcp.mustTool('archive_task', { taskId: other.ref, archived: true });
    expect((await ok(`/api/w/${ws}/tasks/${other.ref}`, { token: owner })).archived).toBe(true);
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
    expect((await mcp.tool('set_criterion', { taskId: t.ref, criterionId: c.id, remove: true })).isError).toBe(true);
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
    await mcp.mustTool('complete_task', { taskId: t.ref });
  });

  it('rewords, removes and hands off unowned criteria; one handed to a person is theirs to tick', async () => {
    const { ws, owner, ownerActorId, agent, mcp } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch post', assigneeIds: [agent.actorId], criteria: ['Draft', 'Images', 'Legal'] } });
    const [draft, images, legal] = (await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria;
    await mcp.mustTool('set_criterion', { taskId: t.ref, criterionId: draft.id, text: 'First draft' });
    await mcp.mustTool('set_criterion', { taskId: t.ref, criterionId: images.id, remove: true });
    // Handing a met criterion to a person asks for their check again; ticking it for them in the same call is refused.
    await mcp.mustTool('set_criterion', { taskId: t.ref, criterionId: legal.id, met: true });
    expect((await mcp.tool('set_criterion', { taskId: t.ref, criterionId: legal.id, ownerActorId, met: true })).isError).toBe(true);
    await mcp.mustTool('set_criterion', { taskId: t.ref, criterionId: legal.id, ownerActorId });
    const after = (await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria;
    expect(after.map((c: any) => [c.text, c.ownerActorId ?? null, !!c.met])).toEqual([['First draft', null, false], ['Legal', ownerActorId, false]]);
    expect((await mcp.tool('complete_task', { taskId: t.ref })).text).toMatch(/request_review/);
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
