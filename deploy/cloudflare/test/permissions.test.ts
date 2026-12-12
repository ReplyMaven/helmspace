import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpAskingClient, mcpClient, ok, signIn } from './helpers';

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
  it('changes any task its person can see, as its person could: assign, edit, finish and archive it', async () => {
    const { ws, owner, ownerActorId, agent, mcp, task } = await setup();
    await mcp.mustTool('assign_task', { taskId: task.ref, actorIds: ['me'] });
    await mcp.mustTool('unassign_task', { taskId: task.ref, actorIds: [ownerActorId] });
    await mcp.mustTool('update_task', { taskId: task.ref, title: 'Pricing page copy, v2' });
    await mcp.mustTool('complete_task', { taskId: task.ref });
    const t = await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner });
    // Finished, it goes back to its person to review, who is put on it again.
    expect(t).toMatchObject({ title: 'Pricing page copy, v2', status: 'needs_attention' });
    expect(t.assignees.map((a: any) => a.id)).toEqual([agent.actorId, ownerActorId]);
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

  it("on its own, leaves its person's criteria to them and hands over the link where their app can't ask", async () => {
    const { ws, owner, ownerActorId, agent, mcp } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'LinkedIn carousel', assigneeIds: [agent.actorId] } });
    const crit = await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId: 'me' } });
    const c = crit[0];
    expect(c.ownerActorId).toBe(ownerActorId);
    const link = new RegExp(`This is for your person to confirm: ask them, or give them this link: http\\S+/t/${t.ref}$`);
    // Take it over, tick it, reword it, remove it, or add one already met: each is for the person to confirm.
    for (const args of [{ criterionId: c.id, ownerActorId: agent.actorId }, { criterionId: c.id, met: true }, { criterionId: c.id, text: 'Looks fine' },
      { criterionId: c.id, remove: true }, { text: 'Approved by legal', ownerActorId, met: true }]) {
      const r = await mcp.tool('set_criterion', { taskId: t.ref, ...args });
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.text).toMatch(/^review_required: /);
      expect(r.text).toMatch(link);
    }
    // So is canceling or archiving past it.
    for (const tool of [['update_task', { status: 'canceled' }], ['archive_task', {}]] as const) {
      const r = await mcp.tool(tool[0], { taskId: t.ref, ...tool[1] });
      expect(r.isError, tool.join(' ')).toBe(true);
      expect(r.text).toMatch(/Your check “Reviewed by you” is still open\./);
      expect(r.text).toMatch(link);
    }
    // Finishing hands it to the person to review, open check and all.
    for (const tool of [['complete_task', {}], ['update_task', { status: 'done' }]] as const) {
      expect((await mcp.mustTool(tool[0], { taskId: t.ref, ...tool[1] })).status, tool[0]).toBe('needs_attention');
    }
    // Asking for a person's check is fine.
    await mcp.mustTool('set_criterion', { taskId: t.ref, text: 'Approved by legal', ownerActorId });
    // Once the person ticks theirs, finishing still goes to them.
    const after = await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner });
    for (const x of after.criteria) await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { criterionId: x.id, met: true } });
    await mcp.mustTool('complete_task', { taskId: t.ref });
  });

  it('meets unowned criteria itself and then finishes the task', async () => {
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
    expect((await mcp.tool('update_task', { taskId: t.ref, status: 'canceled' })).text).toMatch(/Your check “Legal” is still open\. This is for your person to confirm/);
  });

  it('asks its person in their chat app, and what they confirm is theirs', async () => {
    const { ws, owner, ownerActorId, agent } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'LinkedIn carousel', assigneeIds: [agent.actorId] } });
    const [c] = await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId: 'me' } });
    const yes = await mcpAskingClient(ws, agent.token, () => ({ action: 'accept', content: { confirm: true } }));
    await yes.mustTool('set_criterion', { taskId: t.ref, criterionId: c.id, met: true });
    expect(yes.asked).toEqual([`Your check “Reviewed by you” on ${t.ref} “LinkedIn carousel”: mark it met?`]);
    // Ticked by the person, who confirmed it.
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).criteria[0]).toMatchObject({ met: true, metBy: { id: ownerActorId } });
    await yes.mustTool('complete_task', { taskId: t.ref });
    expect(yes.asked).toHaveLength(1);

    // A raised hand: the person answers through the agent.
    const hand = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Hook', assigneeIds: [agent.actorId], status: 'in_progress' } });
    await yes.mustTool('request_review', { taskId: hand.ref, message: 'Which hook?' });
    await yes.mustTool('add_comment', { taskId: hand.ref, body: 'The blue one.', answer: true });
    expect(yes.asked[1]).toBe(`Post this as your answer on ${hand.ref} “Hook”, and send it back to work?\n\nThe blue one.`);
    expect((await ok(`/api/w/${ws}/tasks/${hand.ref}`, { token: owner }) as any).status).toBe('in_progress');
    await yes.mustTool('request_review', { taskId: hand.ref, message: 'And the font?' });
    expect(await yes.mustTool('start_task', { taskId: hand.ref })).toMatchObject({ status: 'in_progress' });
    // Without answer, a comment is the agent's own and the hand stays up.
    await yes.mustTool('request_review', { taskId: hand.ref, message: 'Size?' });
    await yes.mustTool('add_comment', { taskId: hand.ref, body: 'Still looking into it.' });
    expect((await ok(`/api/w/${ws}/tasks/${hand.ref}`, { token: owner }) as any).status).toBe('needs_attention');

    // The person says no, or doesn't answer.
    const t2 = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pricing page', assigneeIds: [agent.actorId] } });
    await ok(`/api/w/${ws}/tasks/${t2.ref}/criteria`, { token: owner, body: { text: 'Reviewed by you', ownerActorId: 'me' } });
    const no = await mcpAskingClient(ws, agent.token, () => ({ action: 'decline' }));
    expect((await no.tool('update_task', { taskId: t2.ref, status: 'canceled' })).text).toBe(`review_required: Your person said no to: Close ${t2.ref} “Pricing page”? Your check “Reviewed by you” is still open.`);
    const gone = await mcpAskingClient(ws, agent.token, () => ({ action: 'cancel' }));
    expect((await gone.tool('update_task', { taskId: t2.ref, status: 'canceled' })).text).toMatch(new RegExp(`^review_required: Your person did not answer\\. Ask them in the chat, or give them this link: http\\S+/t/${t2.ref}$`));
    expect((await ok(`/api/w/${ws}/tasks/${t2.ref}`, { token: owner }) as any).status).not.toBe('canceled');
  });

  it("leaves someone else's criteria to them, with whose they are and the link", async () => {
    const { ws, owner, agent } = await setup();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'dana@acme.test' } });
    const dana = await signIn('dana@acme.test', 'Dana Lee');
    const danaActorId = (await ok(`/api/w/${ws}`, { token: dana })).you.actorId;
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Contract', assigneeIds: [agent.actorId] } });
    const [c] = await ok(`/api/w/${ws}/tasks/${t.ref}/criteria`, { token: owner, body: { text: 'Signed off', ownerActorId: danaActorId } });
    // Even an app that can ask: its person can't confirm for Dana.
    const app = await mcpAskingClient(ws, agent.token, () => ({ action: 'accept', content: { confirm: true } }));
    const tick = await app.tool('set_criterion', { taskId: t.ref, criterionId: c.id, met: true });
    expect(tick.text).toMatch(new RegExp(`^forbidden: This criterion is for Dana Lee to check\\. They can do it here: http\\S+/t/${t.ref}$`));
    const close = await app.tool('update_task', { taskId: t.ref, status: 'canceled' });
    expect(close.text).toMatch(new RegExp(`^review_required: “Signed off” is for Dana Lee to check\\. Use request_review to ask them, or they can check it here: http\\S+/t/${t.ref}$`));
    expect(app.asked).toEqual([]);
  });

  it('runs projects, labels, sharing and schedules for its person', async () => {
    const { ws, owner, ownerActorId, mcp } = await setup();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'dana@acme.test' } });
    const dana = await signIn('dana@acme.test', 'Dana Lee');
    const danaActorId = (await ok(`/api/w/${ws}`, { token: dana })).you.actorId;
    // A private project, with its person in it; then members, look, brief, and opening it up.
    const p = await mcp.mustTool('create_project', { name: 'Rebrand', private: true });
    expect(p.url).toMatch(new RegExp(`/projects/${p.id}$`));
    expect((await ok(`/api/w/${ws}/projects`, { token: owner }) as any[]).find((x) => x.id === p.id).memberIds).toEqual([ownerActorId]);
    await mcp.mustTool('add_project_members', { projectId: p.id, actorIds: [danaActorId] });
    await mcp.mustTool('remove_project_member', { projectId: p.id, actorId: danaActorId });
    await mcp.mustTool('update_project', { projectId: p.id, name: 'Rebrand 2027', color: '#F472B6', description: 'New name by March.', private: false });
    expect(await ok(`/api/w/${ws}/projects/${p.id}`, { token: dana })).toMatchObject({ name: 'Rebrand 2027', description: 'New name by March.', private: false });
    await mcp.mustTool('update_project', { projectId: p.id, archived: true });
    // Labels.
    const label = await mcp.mustTool('create_label', { name: 'urgent' });
    await mcp.mustTool('update_label', { labelId: label.id, name: 'Urgent', color: '#EF4444' });
    expect((await ok(`/api/w/${ws}/labels`, { token: owner }) as any[]).find((l) => l.id === label.id)).toMatchObject({ name: 'Urgent', color: '#EF4444' });
    // Who sees a task: open it to the workspace, then a public link.
    const secret = await mcp.mustTool('create_project', { name: 'Board', private: true });
    const t = await mcp.mustTool('create_task', { title: 'Q1 deck', projectId: secret.id });
    expect(t.url).toMatch(new RegExp(`/t/${t.ref}$`));
    expect((await call(`/api/w/${ws}/tasks/${t.ref}`, { token: dana })).status).toBe(404);
    await mcp.mustTool('set_task_access', { taskId: t.ref, open: true });
    expect((await call(`/api/w/${ws}/tasks/${t.ref}`, { token: dana })).status).toBe(200);
    const share = await mcp.mustTool('share_task', { taskId: t.ref });
    expect(share.url).toMatch(/\/s\//);
    await mcp.mustTool('unshare_task', { taskId: t.ref });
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
