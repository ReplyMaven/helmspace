import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, runnerLink, runnerPair, signIn } from './helpers';

/** Olivia (owner) and Sam (member), each with their own agents. */
async function team() {
  const { ws, owner, ownerActorId } = await bootstrap();
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
  const sam = await signIn('sam@acme.test', 'Sam Ortiz');
  const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
  const oliviaClaude = await connectAgent(ws, owner, 'Claude');
  const samClaude = await connectAgent(ws, sam, 'Claude');
  const samFact = await connectAgent(ws, sam, 'Fact check', 'grokbot');
  return { ws, owner, ownerActorId, sam, samActorId, oliviaClaude, samClaude, samFact };
}

describe('agents work for their person', () => {
  it('a member assigns their own agents and teammates, but not a teammate’s agents', async () => {
    const { ws, owner, sam, samActorId, oliviaClaude, samClaude } = await team();
    const refused = await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Q1 report', assigneeIds: [samClaude.actorId] } });
    expect(refused.status).toBe(403);
    expect(refused.json.error.message).toMatch(/Claude works for Sam Ortiz\. Assign Sam Ortiz instead/);

    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Q1 report', assigneeIds: [samActorId, oliviaClaude.actorId] } });
    expect((await call(`/api/w/${ws}/tasks/${t.ref}/assign`, { token: owner, body: { actorIds: [samClaude.actorId] } })).status).toBe(403);

    // Sam hands it to Sam's own Claude.
    const after = await ok(`/api/w/${ws}/tasks/${t.ref}/assign`, { token: sam, body: { actorIds: [samClaude.actorId] } });
    const claude = after.assignees.find((a: any) => a.id === samClaude.actorId);
    expect(claude.ownerId).toBe(samActorId);
    // Anyone on the task can still take someone else's agent off it.
    await ok(`/api/w/${ws}/tasks/${t.ref}/unassign`, { token: owner, body: { actorIds: [samClaude.actorId] } });
  });

  it('lists people and only the caller’s own agents as assignable; admins still see every agent in Settings', async () => {
    const { ws, owner, sam, oliviaClaude, samClaude, samFact } = await team();
    const forOlivia = (await ok(`/api/w/${ws}/actors`, { token: owner })).map((a: any) => a.id);
    expect(forOlivia).toContain(oliviaClaude.actorId);
    expect(forOlivia).not.toContain(samClaude.actorId);
    const forSam = await ok(`/api/w/${ws}/actors`, { token: sam });
    expect(forSam.map((a: any) => a.id)).toEqual(expect.arrayContaining([samClaude.actorId, samFact.actorId]));
    expect(forSam.map((a: any) => a.id)).not.toContain(oliviaClaude.actorId);
    expect(forSam.map((a: any) => a.name)).toEqual(expect.arrayContaining(['Olivia', 'Sam Ortiz']));

    expect((await ok(`/api/w/${ws}/agents`, { token: sam })).map((a: any) => a.actorId).sort()).toEqual([samClaude.actorId, samFact.actorId].sort());
    expect((await ok(`/api/w/${ws}/agents`, { token: owner })).map((a: any) => a.actorId)).toEqual(expect.arrayContaining([oliviaClaude.actorId, samClaude.actorId]));
  });

  it('an admin sees a teammate’s agent and can remove it, but not how it starts, and cannot change it', async () => {
    const { ws, owner, sam, samClaude, samFact } = await team();
    const agents = `/api/w/${ws}/agents`;
    // Sam's Claude starts on his machine and its app listens for events; his Grok Bot agent has a wake-up link.
    const link = await runnerLink(sam, samClaude.agentId);
    expect((await runnerPair(link.code!, link.verifier, 'sams-mac')).status).toBe(200);
    const ids = (await env.DB.prepare('SELECT agents.workspace_id AS ws, agents.approved_by_user_id AS user FROM agents WHERE id = ?').bind(samClaude.agentId).first<{ ws: string; user: string }>())!;
    await env.DB.prepare("INSERT INTO event_subscriptions (id, workspace_id, agent_id, actor_id, name, url, secret, verified_at, expires_at) VALUES ('sub-1', ?, ?, ?, 'task.assigned', 'https://sam.example/hook', 'x', 0, ?)")
      .bind(ids.ws, samClaude.agentId, samClaude.actorId, Date.now() + 86_400_000).run();
    await env.DB.prepare("INSERT INTO agent_wakeups (agent_id, workspace_id, actor_id, kind, url, key, set_by_user_id, created_at, updated_at) VALUES (?, ?, ?, 'webhook', 'https://sam.example/wake', 'x', ?, 0, 0)")
      .bind(samFact.agentId, ids.ws, samFact.actorId, ids.user).run();
    const row = async (token: string, id = samClaude.agentId) => (await ok(agents, { token })).find((a: any) => a.id === id);
    expect(await row(sam)).toMatchObject({ runner: { machine: 'sams-mac', online: true }, watching: { events: ['task.assigned'] } });
    expect((await row(sam, samFact.agentId)).wakeup).toMatchObject({ host: 'sam.example' });
    expect(await row(owner)).toMatchObject({ display_name: 'Claude', approvedBy: 'Sam Ortiz', runner: null, wakeup: null, watching: null });
    expect(await row(owner, samFact.agentId)).toMatchObject({ approvedBy: 'Sam Ortiz', runner: null, wakeup: null, watching: null });

    const one = `${agents}/${samClaude.agentId}`;
    for (const [method, path, body] of [
      ['PATCH', one, { name: 'Renamed' }], ['POST', `${one}/agents`, { name: 'Another' }],
      ['PUT', `${one}/wakeup`, { url: 'https://bots.grok.test/hook', key: 'k' }], ['DELETE', `${one}/wakeup`, undefined],
      ['DELETE', `${one}/runner`, undefined],
    ] as const) {
      const r = await call(path, { method, token: owner, body });
      expect(r.status, `${method} ${path}`).toBe(403);
    }
    expect(await row(sam)).toMatchObject({ display_name: 'Claude', runner: { machine: 'sams-mac' } });
    // Nor link it to a machine of theirs.
    expect((await runnerLink(owner, samClaude.agentId)).status).toBe(403);

    await ok(one, { method: 'DELETE', token: owner });
    expect(await row(sam)).toBeUndefined();
  });

  it('a teammate’s agent is mentioned only on a task it is assigned to', async () => {
    const { ws, owner, sam, oliviaClaude, samClaude } = await team();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Q1 report' } });
    const comments = `/api/w/${ws}/tasks/${t.ref}/comments`;
    const mention = `Have a look @[actor:${samClaude.actorId}]`;
    const refused = await call(comments, { token: owner, body: { body: mention } });
    expect(refused.status).toBe(403);
    expect(refused.json.error.message).toBe('Claude works for Sam Ortiz and is not on this task. Mention Sam Ortiz instead.');
    // Olivia's agent is refused the same way; it mentions Olivia's own agents freely.
    const mcp = await mcpClient(ws, oliviaClaude.token);
    expect((await mcp.tool('add_comment', { taskId: t.ref, body: mention })).isError).toBe(true);
    await mcp.mustTool('add_comment', { taskId: t.ref, body: `Noted @[actor:${oliviaClaude.actorId}]` });
    // Sam mentions his own agent anywhere.
    await ok(comments, { token: sam, body: { body: mention } });

    // Once Sam puts it on the task, anyone there can.
    await ok(`/api/w/${ws}/tasks/${t.ref}/assign`, { token: sam, body: { actorIds: [samClaude.actorId] } });
    const { commentId } = await ok(comments, { token: owner, body: { body: mention } });
    await mcp.mustTool('add_comment', { taskId: t.ref, body: mention });
    const plain = await ok(comments, { token: owner, body: { body: 'Any update?' } });
    const mentionsFor = async () => ((await (await mcpClient(ws, samClaude.token)).mustTool('get_my_work')) as any).unread
      .filter((i: any) => i.reason === 'mentioned').map((i: any) => i.from.name).sort();
    expect(await mentionsFor()).toEqual(['Claude', 'Olivia', 'Sam Ortiz']);
    // Off the task again: a comment that already mentions it can still be edited, but a new mention is refused.
    await ok(`/api/w/${ws}/tasks/${t.ref}/unassign`, { token: sam, body: { actorIds: [samClaude.actorId] } });
    await ok(`/api/w/${ws}/comments/${commentId}`, { method: 'PATCH', token: owner, body: { body: `${mention}, please` } });
    expect((await call(comments, { token: owner, body: { body: mention } })).status).toBe(403);
    expect((await call(`/api/w/${ws}/comments/${plain.commentId}`, { method: 'PATCH', token: owner, body: { body: mention } })).status).toBe(403);
    // The mentions teammates wrote while it was on the task no longer reach it; its person's does.
    expect(await mentionsFor()).toEqual(['Sam Ortiz']);
  });

  it('an agent assigns its own person’s agents, not anyone else’s', async () => {
    const { ws, oliviaClaude, samClaude, samFact } = await team();
    const mcp = await mcpClient(ws, samClaude.token);
    const t = await mcp.mustTool('create_task', { title: 'Fact-check the report', assigneeIds: ['me', samFact.actorId] });
    expect(t.assignees.map((a: any) => a.id).sort()).toEqual([samClaude.actorId, samFact.actorId].sort());
    const refused = await mcp.tool('assign_task', { taskId: t.ref, actorIds: [oliviaClaude.actorId] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/works for Olivia/);
    const listed = (await mcp.mustTool('list_actors')) as any;
    const ids = (Array.isArray(listed) ? listed : listed.actors ?? listed.items ?? []).map((a: any) => a.id);
    expect(ids).not.toContain(oliviaClaude.actorId);
  });

  it('a person’s tasks include the ones their agents are working on', async () => {
    const { ws, owner, sam, samActorId, samClaude } = await team();
    const t = await ok(`/api/w/${ws}/tasks`, { token: sam, body: { title: 'Newsletter #48', assigneeIds: [samClaude.actorId] } });
    const list = await ok(`/api/w/${ws}/tasks?assignee=${samActorId}`, { token: owner });
    expect(list.tasks.map((x: any) => x.ref)).toContain(t.ref);
  });

  it('a schedule cannot assign a teammate’s agent', async () => {
    const { ws, owner, samClaude, oliviaClaude } = await team();
    const refused = await call(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Weekly report', rrule: 'FREQ=WEEKLY', template: { assigneeIds: [samClaude.actorId] } } });
    expect(refused.status).toBe(403);
    await ok(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Weekly report', rrule: 'FREQ=WEEKLY', template: { assigneeIds: [oliviaClaude.actorId] } } });
  });
});
