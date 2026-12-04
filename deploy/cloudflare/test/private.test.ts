import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn, upload } from './helpers';

/** Olivia (owner) and Sam share the private project Rebrand; Dana is a member of the workspace but not of Rebrand. */
async function team() {
  const { ws, owner, ownerActorId } = await bootstrap();
  for (const email of ['sam@acme.test', 'dana@acme.test']) await ok(`/api/w/${ws}/invites`, { token: owner, body: { email } });
  const sam = await signIn('sam@acme.test', 'Sam Ortiz');
  const dana = await signIn('dana@acme.test', 'Dana Lee');
  const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
  const danaActorId = (await ok(`/api/w/${ws}`, { token: dana })).you.actorId as string;
  const rebrand = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Rebrand', private: true, memberIds: [samActorId] } });
  const secret = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Name shortlist', description: 'Candidate names: Halcyon, Northwind', projectId: rebrand.id, assigneeIds: [samActorId] } });
  return { ws, owner, ownerActorId, sam, samActorId, dana, danaActorId, rebrand, secret };
}

const userIdOf = async (ws: string, token: string, actorId: string) =>
  ((await ok(`/api/w/${ws}/members`, { token })) as any[]).find((m) => m.actorId === actorId).id as string;

describe('private projects', () => {
  it('hide the project and everything under it from people who are not in it', async () => {
    const { ws, owner, sam, dana, rebrand, secret } = await team();
    const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Check the domains', parentTaskId: secret.id } });
    expect(sub.projectId).toBe(rebrand.id);
    await upload(ws, owner, secret.id, 'names.txt', 'text/plain', 'Halcyon');
    await ok(`/api/w/${ws}/tasks/${secret.id}/comments`, { token: owner, body: { body: 'Shortlist attached' } });

    // Sam is in it and sees all of it.
    expect((await call(`/api/w/${ws}/tasks/${secret.ref}`, { token: sam })).status).toBe(200);
    expect((await ok(`/api/w/${ws}/projects`, { token: sam })).map((p: any) => p.id)).toContain(rebrand.id);

    // Dana is not: the project, its tasks, sub-tasks, comments and files do not exist for her.
    expect((await ok(`/api/w/${ws}/projects`, { token: dana })).map((p: any) => p.id)).not.toContain(rebrand.id);
    for (const ref of [secret.ref, secret.id, sub.ref]) expect((await call(`/api/w/${ws}/tasks/${ref}`, { token: dana })).status).toBe(404);
    expect((await call(`/api/w/${ws}/tasks/${secret.id}/activity`, { token: dana })).status).toBe(404);
    expect((await call(`/api/w/${ws}/tasks/${secret.id}/comments`, { token: dana, body: { body: 'hi' } })).status).toBe(404);
    const all = await ok(`/api/w/${ws}/tasks?status=all`, { token: dana });
    expect(all.tasks.map((t: any) => t.id)).not.toContain(secret.id);
    expect((await ok(`/api/w/${ws}/tasks?project=${rebrand.id}`, { token: dana })).tasks).toEqual([]);
    expect(await ok(`/api/w/${ws}/search?q=Halcyon`, { token: dana })).toEqual([]);
    expect(await ok(`/api/w/${ws}/search?q=${secret.ref}`, { token: dana })).toEqual([]);
    expect((await ok(`/api/w/${ws}/search?q=Halcyon`, { token: sam })).map((t: any) => t.id)).toContain(secret.id);

    const counts = await ok(`/api/w/${ws}/counts`, { token: dana });
    expect(counts.projects[rebrand.id]).toBeUndefined();
    expect(counts.openTasks).toBe(0);
  });

  it('agents see what their person sees', async () => {
    const { ws, owner, sam, dana, rebrand, secret } = await team();
    const file = await upload(ws, owner, secret.id, 'names.txt', 'text/plain', 'Halcyon');
    await ok(`/api/w/${ws}/schedules`, { token: sam, body: { title: 'Weekly name check', rrule: 'FREQ=WEEKLY', template: { projectId: rebrand.id } } });
    const samClaude = await connectAgent(ws, sam, 'Claude');
    const danaClaude = await connectAgent(ws, dana, 'Claude');
    const inside = await mcpClient(ws, samClaude.token);
    expect((await inside.mustTool('get_task', { taskId: secret.ref })).id).toBe(secret.id);
    expect(JSON.stringify(await inside.mustTool('list_projects'))).toContain(rebrand.id);
    const seen = JSON.stringify(await inside.mustTool('get_updates', { since: 0 }));
    expect(seen).toContain(secret.id);
    expect(seen).toContain('Weekly name check');

    const outside = await mcpClient(ws, danaClaude.token);
    expect((await outside.tool('get_task', { taskId: secret.ref })).isError).toBe(true);
    expect(JSON.stringify(await outside.mustTool('list_projects'))).not.toContain(rebrand.id);
    expect(JSON.stringify(await outside.mustTool('search_tasks', { query: 'Halcyon' }))).not.toContain(secret.id);
    expect(JSON.stringify(await outside.mustTool('list_tasks', { status: 'all' }))).not.toContain(secret.id);
    // The change feed leaves out the project, its tasks and the schedules that file into it.
    const feed = JSON.stringify(await outside.mustTool('get_updates', { since: 0 }));
    for (const hidden of [secret.id, rebrand.id, 'Rebrand', 'Weekly name check']) expect(feed).not.toContain(hidden);
    expect((await outside.tool('get_attachment', { attachmentId: file.id })).isError).toBe(true);
    expect((await outside.tool('create_task', { title: 'Sneak in', projectId: rebrand.id })).isError).toBe(true);
    // Nor can it change what it cannot see.
    for (const [tool, args] of [['update_task', { title: 'Renamed' }], ['assign_task', { actorIds: ['me'] }], ['complete_task', {}], ['archive_task', { archived: true }]] as const) {
      const r = await outside.tool(tool, { taskId: secret.ref, ...args });
      expect(r.isError, tool).toBe(true);
      expect(r.text, tool).toMatch(/^not_found/);
    }
  });

  it('assignees, mentions and schedules stay inside the project', async () => {
    const { ws, owner, sam, samActorId, danaActorId, rebrand, secret } = await team();
    const refused = await call(`/api/w/${ws}/tasks/${secret.id}/assign`, { token: owner, body: { actorIds: [danaActorId] } });
    expect([refused.status, refused.json.error.code]).toEqual([403, 'forbidden']);
    expect((await call(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Logo', projectId: rebrand.id, assigneeIds: [danaActorId] } })).status).toBe(403);
    const mention = await call(`/api/w/${ws}/tasks/${secret.id}/comments`, { token: owner, body: { body: `Thoughts, @[actor:${danaActorId}]?` } });
    expect([mention.status, mention.json.error.code]).toEqual([400, 'invalid']);
    // Mentioning a member is fine.
    await ok(`/api/w/${ws}/tasks/${secret.id}/comments`, { token: owner, body: { body: `Thoughts, @[actor:${samActorId}]?` } });
    expect((await call(`/api/w/${ws}/schedules`, { token: owner, body: { title: 'Weekly names', rrule: 'FREQ=WEEKLY', template: { projectId: rebrand.id, assigneeIds: [danaActorId] } } })).status).toBe(403);

    // Members' own agents are fine.
    const samClaude = await connectAgent(ws, sam, 'Claude');
    await ok(`/api/w/${ws}/tasks/${secret.id}/assign`, { token: sam, body: { actorIds: [samClaude.actorId] } });
  });

  it('moving a task in asks what to do about assignees who are not members, and sub-tasks move with it', async () => {
    const { ws, owner, dana, danaActorId, rebrand } = await team();
    const danaClaude = await connectAgent(ws, dana, 'Claude');
    const interviews = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Customer interviews', assigneeIds: [danaActorId] } });
    await ok(`/api/w/${ws}/tasks/${interviews.id}/assign`, { token: dana, body: { actorIds: [danaClaude.actorId] } });
    const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Book the calls', parentTaskId: interviews.id, assigneeIds: [danaActorId] } });

    const blocked = await call(`/api/w/${ws}/tasks/${interviews.id}`, { method: 'PATCH', token: owner, body: { projectId: rebrand.id } });
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.details.outsiders.map((o: any) => o.actorId).sort()).toEqual([danaActorId, danaClaude.actorId].sort());
    expect((await call(`/api/w/${ws}/tasks/${sub.id}`, { method: 'PATCH', token: owner, body: { projectId: rebrand.id } })).status).toBe(400);

    const moved = await ok(`/api/w/${ws}/tasks/${interviews.id}`, { method: 'PATCH', token: owner, body: { projectId: rebrand.id, outsiders: 'unassign' } });
    expect(moved.projectId).toBe(rebrand.id);
    const detail = await ok(`/api/w/${ws}/tasks/${interviews.id}`, { token: owner });
    expect(detail.assignees).toEqual([]);
    expect(detail.subtasks[0].projectId).toBe(rebrand.id);
    expect(detail.subtasks[0].assignees).toEqual([]);
    expect((await call(`/api/w/${ws}/tasks/${sub.ref}`, { token: dana })).status).toBe(404);

    // "add" brings the people in instead.
    const brief = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Brand brief', assigneeIds: [danaActorId] } });
    await ok(`/api/w/${ws}/tasks/${brief.id}`, { method: 'PATCH', token: owner, body: { projectId: rebrand.id, outsiders: 'add' } });
    expect((await ok(`/api/w/${ws}/projects`, { token: owner })).find((p: any) => p.id === rebrand.id).memberIds).toContain(danaActorId);
    expect((await call(`/api/w/${ws}/tasks/${brief.ref}`, { token: dana })).status).toBe(200);
  });

  it('members manage who is in it; admins can join; leaving takes you and your agents off its open tasks', async () => {
    const { ws, owner, ownerActorId, sam, samActorId, dana, danaActorId, rebrand, secret } = await team();
    // Dana is not in it, so for her it does not exist.
    expect((await call(`/api/w/${ws}/projects/${rebrand.id}/members`, { token: dana, body: { actorIds: [danaActorId] } })).status).toBe(404);
    // As an admin she sees it in the list and can join.
    await ok(`/api/w/${ws}/members/${await userIdOf(ws, owner, danaActorId)}`, { method: 'PATCH', token: owner, body: { role: 'admin' } });
    const listed = (await ok(`/api/w/${ws}/projects`, { token: dana })).find((p: any) => p.id === rebrand.id);
    expect(listed).toMatchObject({ private: true, member: false });
    expect([...listed.memberIds].sort()).toEqual([ownerActorId, samActorId].sort());
    expect((await call(`/api/w/${ws}/tasks/${secret.ref}`, { token: dana })).status).toBe(404);
    await ok(`/api/w/${ws}/projects/${rebrand.id}/members`, { token: dana, body: { actorIds: [danaActorId] } });
    expect((await call(`/api/w/${ws}/tasks/${secret.ref}`, { token: dana })).status).toBe(200);

    // Sam leaves: he and his agent come off its open tasks, and his inbox no longer shows them.
    const samClaude = await connectAgent(ws, sam, 'Claude');
    await ok(`/api/w/${ws}/tasks/${secret.id}/assign`, { token: sam, body: { actorIds: [samClaude.actorId] } });
    await ok(`/api/w/${ws}/projects/${rebrand.id}/members/${samActorId}`, { method: 'DELETE', token: owner });
    expect((await ok(`/api/w/${ws}/tasks/${secret.id}`, { token: owner })).assignees).toEqual([]);
    expect((await call(`/api/w/${ws}/tasks/${secret.ref}`, { token: sam })).status).toBe(404);
    expect(JSON.stringify(await ok(`/api/w/${ws}/inbox`, { token: sam }))).not.toContain(secret.id);
    expect((await ok(`/api/w/${ws}/counts`, { token: sam })).inboxUnread).toBe(0);

    // A private project keeps at least one member.
    const solo = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Q3 budget', private: true } });
    expect((await call(`/api/w/${ws}/projects/${solo.id}/members/${ownerActorId}`, { method: 'DELETE', token: owner })).status).toBe(400);
  });

  it('making a project private keeps the people working in it; making it open shows it to everyone', async () => {
    const { ws, owner, ownerActorId, sam, dana, danaActorId } = await team();
    const social = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Social' } });
    const post = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch post', projectId: social.id, assigneeIds: [danaActorId] } });
    await ok(`/api/w/${ws}/projects/${social.id}`, { method: 'PATCH', token: owner, body: { private: true } });
    expect((await ok(`/api/w/${ws}/projects`, { token: owner })).find((p: any) => p.id === social.id).memberIds.sort()).toEqual([ownerActorId, danaActorId].sort());
    expect((await call(`/api/w/${ws}/tasks/${post.ref}`, { token: dana })).status).toBe(200);
    expect((await call(`/api/w/${ws}/tasks/${post.ref}`, { token: sam })).status).toBe(404);
    await ok(`/api/w/${ws}/projects/${social.id}`, { method: 'PATCH', token: owner, body: { private: false } });
    expect((await call(`/api/w/${ws}/tasks/${post.ref}`, { token: sam })).status).toBe(200);
  });

  it("a member's agent moves a task out of a private project, as its person could", async () => {
    const { ws, sam, rebrand } = await team();
    const mcp = await mcpClient(ws, (await connectAgent(ws, sam, 'Sam Claude')).token);
    const draft = await mcp.mustTool('create_task', { title: 'Draft names', projectId: rebrand.id });
    expect(await mcp.mustTool('update_task', { taskId: draft.ref, projectId: null })).toMatchObject({ projectId: null });
  });

  it("only the project's people move a task out of a private project, even one opened to the workspace", async () => {
    const { ws, owner, sam, dana, secret } = await team();
    await ok(`/api/w/${ws}/tasks/${secret.id}/access`, { method: 'PUT', token: owner, body: { openToWorkspace: true } });
    expect((await call(`/api/w/${ws}/tasks/${secret.id}`, { token: dana })).status).toBe(200);
    // Dana can see it, but where it lives is for the project's people to decide.
    const moved = await call(`/api/w/${ws}/tasks/${secret.id}`, { method: 'PATCH', token: dana, body: { projectId: null } });
    expect([moved.status, moved.json.error.message]).toEqual([403, 'Only members of the private project can move this task out of it']);
    // Nor can her agent.
    const danaClaude = await mcpClient(ws, (await connectAgent(ws, dana, 'Claude')).token);
    expect((await danaClaude.tool('update_task', { taskId: secret.id, projectId: null })).text).toBe('forbidden: Only members of the private project can move this task out of it');
    await ok(`/api/w/${ws}/tasks/${secret.id}`, { method: 'PATCH', token: sam, body: { projectId: null } });
  });

  it('a member who is removed and later rejoins does not get their private projects back', async () => {
    const { ws, owner, sam, samActorId, rebrand, secret } = await team();
    expect((await call(`/api/w/${ws}/tasks/${secret.id}`, { token: sam })).status).toBe(200);
    await ok(`/api/w/${ws}/members/${await userIdOf(ws, owner, samActorId)}`, { method: 'DELETE', token: owner });
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
    const back = await signIn('sam@acme.test');
    expect((await call(`/api/w/${ws}/tasks/${secret.id}`, { token: back })).status).toBe(404);
    const projects = (await ok(`/api/w/${ws}/projects`, { token: back })) as any[];
    expect(projects.find((p) => p.id === rebrand.id)).toBeUndefined();
  });
});
