import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

const listed = async (ws: string, token: string, id: string) => ((await ok(`/api/w/${ws}/projects`, { token })) as any[]).find((p) => p.id === id);

describe('project status, dates and lead', () => {
  it('creates, updates and lists status, dates and lead, closed projects included', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const plain = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blog' } });
    expect(plain).toMatchObject({ status: 'in_progress', startDate: null, targetDate: null, lead: null });
    expect(await listed(ws, owner, plain.id)).toMatchObject({ status: 'in_progress', startDate: null, targetDate: null, lead: null });

    const made = await ok(`/api/w/${ws}/projects`, {
      token: owner, body: { name: 'Q1 launch', status: 'planned', startDate: '2026-11-20', targetDate: '2026-12-05', leadId: 'me' },
    });
    expect(made).toMatchObject({ status: 'planned', startDate: '2026-11-20', targetDate: '2026-12-05', lead: { id: ownerActorId, kind: 'user', name: 'Olivia' } });
    expect(await listed(ws, owner, made.id)).toMatchObject({ status: 'planned', startDate: '2026-11-20', targetDate: '2026-12-05', lead: { id: ownerActorId } });

    // Only the fields given change; null clears.
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { status: 'on_hold', targetDate: '2026-12-12' } });
    expect(await listed(ws, owner, made.id)).toMatchObject({ status: 'on_hold', startDate: '2026-11-20', targetDate: '2026-12-12', lead: { id: ownerActorId } });
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { startDate: null, leadId: null } });
    expect(await listed(ws, owner, made.id)).toMatchObject({ status: 'on_hold', startDate: null, targetDate: '2026-12-12', lead: null });

    // A start after the target is refused, against the stored target or in one request.
    expect((await call(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { startDate: '2026-12-20' } })).status).toBe(400);
    expect((await call(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Backwards', startDate: '2026-12-05', targetDate: '2026-11-20' } })).status).toBe(400);

    // The change is in the activity feed.
    const feed = await (await mcpClient(ws, (await connectAgent(ws, owner, 'Claude')).token)).mustTool('get_updates', { since: 0 });
    expect(feed.events.some((e: any) => e.type === 'project_updated' && e.payload.status === 'on_hold')).toBe(true);

    // Completed and canceled projects are still listed, and their tasks stay in them.
    const shipped = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Shipped', status: 'completed' } });
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Wrap-up post', projectId: shipped.id } });
    await ok(`/api/w/${ws}/projects/${plain.id}`, { method: 'PATCH', token: owner, body: { status: 'canceled' } });
    expect((await listed(ws, owner, shipped.id)).status).toBe('completed');
    expect((await listed(ws, owner, plain.id)).status).toBe('canceled');
    expect((await ok(`/api/w/${ws}/tasks?project=${shipped.id}`, { token: owner })).tasks.map((t: any) => t.id)).toEqual([task.id]);
  });

  it('counts progress over top-level tasks that are not archived, deleted or canceled', async () => {
    const { ws, owner } = await bootstrap();
    const project = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Launch' } });
    const t: any[] = [];
    for (const title of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) t.push(await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title, projectId: project.id } }));
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Sub', projectId: project.id, parentTaskId: t[0].id } });
    await ok(`/api/w/${ws}/tasks/${t[0].id}`, { method: 'PATCH', token: owner, body: { status: 'done' } });
    await ok(`/api/w/${ws}/tasks/${t[1].id}`, { method: 'PATCH', token: owner, body: { status: 'done' } });
    await ok(`/api/w/${ws}/tasks/${t[2].id}`, { method: 'PATCH', token: owner, body: { status: 'canceled' } });
    await ok(`/api/w/${ws}/tasks/${t[3].id}/archive`, { token: owner, body: { archived: true } });
    await ok(`/api/w/${ws}/tasks/${t[4].id}`, { method: 'DELETE', token: owner });
    // Left: One (done), Two (done), Six (open).
    expect((await listed(ws, owner, project.id)).progress).toEqual({ done: 2, total: 3 });
  });

  it('only lets someone who can lead it lead it', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    for (const email of ['sam@acme.test', 'dana@acme.test']) await ok(`/api/w/${ws}/invites`, { token: owner, body: { email } });
    const sam = await signIn('sam@acme.test', 'Sam Ortiz');
    const dana = await signIn('dana@acme.test', 'Dana Lee');
    const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
    const danaActorId = (await ok(`/api/w/${ws}`, { token: dana })).you.actorId as string;
    const info = await ok(`/api/w/${ws}`, { token: owner });
    const system = info.actors.find((a: any) => a.kind === 'system');
    expect(system).toBeTruthy();
    const agent = await connectAgent(ws, owner, 'Claude');

    const open = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Newsletter' } });
    const patch = (leadId: string) => call(`/api/w/${ws}/projects/${open.id}`, { method: 'PATCH', token: owner, body: { leadId } });
    expect((await patch('nobody-here')).status).toBe(400);
    expect((await patch(system.id)).status).toBe(400);
    expect((await call(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Odd', leadId: system.id } })).status).toBe(400);
    // A person or an agent can lead an open project.
    expect((await patch(danaActorId)).status).toBe(200);
    expect((await patch(agent.actorId)).status).toBe(200);
    expect((await listed(ws, owner, open.id)).lead).toMatchObject({ id: agent.actorId, kind: 'agent', name: 'Claude' });

    // A private project: Dana is not in it, so she cannot lead it; Sam and Olivia's agent can.
    const rebrand = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Rebrand', private: true, memberIds: [samActorId] } });
    const lead = (leadId: string) => call(`/api/w/${ws}/projects/${rebrand.id}`, { method: 'PATCH', token: owner, body: { leadId } });
    const refused = await lead(danaActorId);
    expect(refused.status).toBe(400);
    expect(refused.json.error.message).toContain('Dana Lee');
    expect((await call(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Secret', private: true, leadId: danaActorId } })).status).toBe(400);
    expect((await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Secret', private: true, memberIds: [danaActorId], leadId: danaActorId } })).lead.id).toBe(danaActorId);
    expect((await lead(agent.actorId)).status).toBe(200);
    expect((await lead(samActorId)).status).toBe(200);

    // Taking Sam out of it takes him off as lead.
    await ok(`/api/w/${ws}/projects/${rebrand.id}/members/${samActorId}`, { method: 'DELETE', token: owner });
    expect((await listed(ws, owner, rebrand.id)).lead).toBeNull();

    // Making a project private keeps its lead in it.
    await ok(`/api/w/${ws}/projects/${open.id}`, { method: 'PATCH', token: owner, body: { leadId: danaActorId } });
    await ok(`/api/w/${ws}/projects/${open.id}`, { method: 'PATCH', token: owner, body: { private: true } });
    const now = await listed(ws, owner, open.id);
    expect(now.lead.id).toBe(danaActorId);
    expect(now.memberIds).toEqual(expect.arrayContaining([ownerActorId, danaActorId]));
  });

  it('drops a lead who loses access: a revoked agent, a person who left, or an agent they connected', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam Ortiz');
    const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
    const mine = await connectAgent(ws, owner, 'Claude');
    const samsAgent = await connectAgent(ws, sam, 'Sam’s Claude');
    const make = async (name: string, leadId: string) => (await ok(`/api/w/${ws}/projects`, { token: owner, body: { name, leadId } })).id as string;
    const byAgent = await make('Newsletter', mine.actorId);
    const bySam = await make('Rebrand', samActorId);
    const bySamsAgent = await make('Audit', samsAgent.actorId);
    const kept = await make('Launch', 'me');

    await ok(`/api/w/${ws}/agents/${mine.agentId}`, { method: 'DELETE', token: owner });
    expect((await listed(ws, owner, byAgent)).lead).toBeNull();
    expect((await listed(ws, owner, bySam)).lead.id).toBe(samActorId);

    const samId = (await ok(`/api/w/${ws}/members`, { token: owner })).find((m: any) => m.email === 'sam@acme.test').id;
    await ok(`/api/w/${ws}/members/${samId}`, { method: 'DELETE', token: owner });
    expect((await listed(ws, owner, bySam)).lead).toBeNull();
    expect((await listed(ws, owner, bySamsAgent)).lead).toBeNull();
    expect((await listed(ws, owner, kept)).lead).not.toBeNull();
  });

  it('lets agents set status, dates and lead over MCP, but not rename', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const { tool, mustTool } = await mcpClient(ws, agent.token);
    const made = await mustTool('create_project', { name: 'Burton audit', status: 'planned', targetDate: '2026-11-26', leadId: 'me' });
    expect(made).toMatchObject({ status: 'planned', targetDate: '2026-11-26', lead: { id: agent.actorId } });

    await mustTool('update_project', { projectId: made.id, status: 'on_hold', startDate: '2026-11-01', leadId: ownerActorId });
    const p = (await mustTool('list_projects')).items.find((x: any) => x.id === made.id);
    expect(p).toMatchObject({ status: 'on_hold', startDate: '2026-11-01', targetDate: '2026-11-26', lead: { id: ownerActorId }, progress: { done: 0, total: 0 } });

    expect((await tool('update_project', { projectId: made.id, leadId: 'nobody-here' })).isError).toBe(true);
    expect((await tool('update_project', { projectId: made.id, status: 'paused' })).isError).toBe(true);
    // Renaming is for people: the tool does not take a name, and the API refuses agents that send one.
    await mustTool('update_project', { projectId: made.id, name: 'Renamed' } as any);
    expect((await listed(ws, owner, made.id)).name).toBe('Burton audit');

    await mustTool('update_project', { projectId: made.id, status: 'completed' });
    expect((await mustTool('list_projects')).items.find((x: any) => x.id === made.id).status).toBe('completed');
  });
});
