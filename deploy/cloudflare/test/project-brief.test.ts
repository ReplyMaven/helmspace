import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

const BRIEF = '## Goal\nShip the spring launch by **May 1**.\n\nTone: plain, no hype.';

describe('project brief', () => {
  it('is written on create, edited by people and their agents, and read with the project and its tasks', async () => {
    const { ws, owner } = await bootstrap();
    const made = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Spring launch', description: `${BRIEF}\n\n` } });
    expect(made.description).toBe(BRIEF);
    expect(await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).toMatchObject({ id: made.id, name: 'Spring launch', status: 'in_progress', description: BRIEF });
    // The list stays light: no briefs in it.
    expect(((await ok(`/api/w/${ws}/projects`, { token: owner })) as any[]).find((p) => p.id === made.id)).not.toHaveProperty('description');
    expect((await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blank' } })).description).toBe('');

    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { description: 'Ship by May 8.' } });
    expect((await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).description).toBe('Ship by May 8.');

    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch post', projectId: made.id } });
    expect((await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner })).project).toEqual({ id: made.id, name: 'Spring launch', description: 'Ship by May 8.' });
    const loose = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'No project' } });
    expect((await ok(`/api/w/${ws}/tasks/${loose.ref}`, { token: owner })).project).toBeNull();

    // Agents read it with get_project and get_task, and write or rewrite it as their person could.
    const agent = await mcpClient(ws, (await connectAgent(ws, owner, 'Claude')).token);
    expect(await agent.mustTool('get_project', { projectId: made.id })).toMatchObject({ description: 'Ship by May 8.' });
    expect((await agent.mustTool('get_task', { taskId: task.ref })).project).toMatchObject({ description: 'Ship by May 8.' });
    expect(await agent.mustTool('create_project', { name: 'Research', description: 'Find 10 competitors.' })).toMatchObject({ description: 'Find 10 competitors.' });
    await agent.mustTool('update_project', { projectId: made.id, description: 'Ship by May 15.' });
    expect((await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).description).toBe('Ship by May 15.');

    // The activity log notes the change without copying the text.
    const feed = await agent.mustTool('get_updates', { since: 0 });
    expect(feed.events.find((e: any) => e.type === 'project_updated' && e.payload.description)?.payload.description).toBe(true);
  });

  it('stays inside a private project', async () => {
    const { ws, owner } = await bootstrap();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'dana@acme.test' } });
    const dana = await signIn('dana@acme.test', 'Dana Lee');
    const secret = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Rebrand', private: true, description: 'Candidate names: Halcyon' } });
    expect((await call(`/api/w/${ws}/projects/${secret.id}`, { token: dana })).status).toBe(404);

    // A task opened to the workspace shows, but its private project's brief does not.
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pick a font', projectId: secret.id } });
    await ok(`/api/w/${ws}/tasks/${task.id}/access`, { method: 'PUT', token: owner, body: { openToWorkspace: true } });
    const seen = await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: dana });
    expect(seen.project).toBeNull();
    expect(JSON.stringify(seen)).not.toContain('Halcyon');
    expect((await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner })).project.description).toBe('Candidate names: Halcyon');
  });
});
