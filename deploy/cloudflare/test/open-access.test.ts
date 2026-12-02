import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

/** Olivia's private project with a task and a sub-task under it; Sam is in the workspace but not the project. */
async function setup() {
  const base = await bootstrap();
  const { ws, owner } = base;
  await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'sam@acme.test' } });
  const sam = await signIn('sam@acme.test', 'Sam');
  const samActorId = (await ok(`/api/w/${ws}`, { token: sam })).you.actorId as string;
  const project = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Rebrand', private: true } });
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'New logo', projectId: project.id } });
  const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Export the SVG', parentTaskId: task.id } });
  const access = (token: string, id: string, open: boolean) => call(`/api/w/${ws}/tasks/${id}/access`, { method: 'PUT', token, body: { openToWorkspace: open } });
  const sees = async (token: string, ref: string) => (await call(`/api/w/${ws}/tasks/${ref}`, { token })).status === 200;
  return { ...base, sam, samActorId, project, task, sub, access, sees };
}

describe('opening a task in a private project to the workspace', () => {
  it('lets everyone in the workspace see it and its sub-tasks, and work on it like any open task', async () => {
    const s = await setup();
    expect(await s.sees(s.sam, s.task.ref)).toBe(false);
    expect((await ok(`/api/w/${s.ws}/tasks/${s.task.id}/assign`, { token: s.owner, body: { actorIds: [s.samActorId] } }).catch((e) => e.message))).toMatch(/403/);

    expect((await s.access(s.owner, s.task.id, true)).status).toBe(200);
    expect(await s.sees(s.sam, s.task.ref)).toBe(true);
    expect(await s.sees(s.sam, s.sub.ref)).toBe(true);
    const detail = await ok(`/api/w/${s.ws}/tasks/${s.task.ref}`, { token: s.sam });
    expect(detail).toMatchObject({ openToWorkspace: true, openThrough: null, subtasks: [{ title: 'Export the SVG' }] });
    expect(await ok(`/api/w/${s.ws}/tasks/${s.sub.ref}`, { token: s.sam })).toMatchObject({ openToWorkspace: true, openThrough: { ref: s.task.ref } });
    expect((await ok(`/api/w/${s.ws}/tasks?status=all`, { token: s.sam })).tasks.map((t: any) => t.title)).toContain('New logo');
    expect((await ok(`/api/w/${s.ws}/search?q=logo`, { token: s.sam })).map((t: any) => t.title)).toContain('New logo');

    // Anyone in the workspace can now be assigned, mentioned, and add sub-tasks, which are open too.
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/assign`, { token: s.owner, body: { actorIds: [s.samActorId] } });
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/comments`, { token: s.sam, body: { body: `On it, @[actor:${s.ownerActorId}]` } });
    const mine = await ok(`/api/w/${s.ws}/tasks`, { token: s.sam, body: { title: 'Dark version', parentTaskId: s.task.id } });
    expect(await ok(`/api/w/${s.ws}/tasks/${mine.ref}`, { token: s.sam })).toMatchObject({ openToWorkspace: true });
    expect((await ok(`/api/w/${s.ws}/inbox`, { token: s.sam })).some((e: any) => e.task?.id === s.task.id && e.reason === 'assigned')).toBe(true);

    const thread = (await ok(`/api/w/${s.ws}/tasks/${s.task.ref}/activity`, { token: s.owner })).items as any[];
    expect(thread.find((i) => i.type === 'task_access_changed')).toMatchObject({ payload: { openToWorkspace: true } });
  });

  it('closes again for the whole tree, and only from the top', async () => {
    const s = await setup();
    await s.access(s.owner, s.task.id, true);
    expect((await s.access(s.owner, s.sub.id, false)).json.error.message).toMatch(new RegExp(`Close ${s.task.ref}`));
    expect((await s.access(s.owner, s.task.id, false)).status).toBe(200);
    expect(await s.sees(s.sam, s.task.ref)).toBe(false);
    expect(await s.sees(s.sam, s.sub.ref)).toBe(false);
  });

  it('is for the project’s members to decide, and only on private projects', async () => {
    const s = await setup();
    await s.access(s.owner, s.task.id, true);
    // Sam can see it now, but isn't in Rebrand.
    expect((await s.access(s.sam, s.task.id, false)).status).toBe(403);
    const open = await ok(`/api/w/${s.ws}/tasks`, { token: s.owner, body: { title: 'Not in a project' } });
    expect((await s.access(s.owner, open.id, true)).status).toBe(400);
    // Agents have no way to change it: the route takes a person's session only.
    const agent = await connectAgent(s.ws, s.owner, 'Claude');
    expect((await call(`/api/w/${s.ws}/tasks/${s.task.id}/access`, { method: 'PUT', token: agent.token, body: { openToWorkspace: false } })).status).toBe(401);
  });

  it('closes when the task moves to another project', async () => {
    const s = await setup();
    await s.access(s.owner, s.task.id, true);
    const other = await ok(`/api/w/${s.ws}/projects`, { token: s.owner, body: { name: 'Board deck', private: true } });
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}`, { method: 'PATCH', token: s.owner, body: { projectId: other.id, outsiders: 'unassign' } });
    expect(await s.sees(s.sam, s.task.ref)).toBe(false);
    expect(await s.sees(s.sam, s.sub.ref)).toBe(false);
    expect((await ok(`/api/w/${s.ws}/tasks/${s.task.ref}`, { token: s.owner })).openToWorkspace).toBe(false);
  });

  it('shows it to the agents of people outside the project', async () => {
    const s = await setup();
    const agent = await connectAgent(s.ws, s.sam, 'Sam’s Claude');
    const { client, tool } = await mcpClient(s.ws, agent.token);
    try {
      expect((await tool('get_task', { taskId: s.task.ref })).isError).toBe(true);
      await s.access(s.owner, s.task.id, true);
      const got = await tool('get_task', { taskId: s.task.ref });
      expect(got.isError).toBe(false);
      expect(got.data).toMatchObject({ title: 'New logo', openToWorkspace: true });
    } finally {
      await client.close();
    }
  });
});
