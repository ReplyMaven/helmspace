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
    expect((await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner })).project).toEqual({ id: made.id, name: 'Spring launch', summary: '', description: 'Ship by May 8.' });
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

  it('has a one-line summary beside the brief, read and written by people and their agents', async () => {
    const { ws, owner } = await bootstrap();
    const made = await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Website', summary: '  The marketing site and its blog  ' } });
    expect(made.summary).toBe('The marketing site and its blog');
    expect((await ok(`/api/w/${ws}/projects`, { token: owner, body: { name: 'Blank' } })).summary).toBe('');
    // The list stays light: no summaries in it either.
    expect(((await ok(`/api/w/${ws}/projects`, { token: owner })) as any[]).find((p) => p.id === made.id)).not.toHaveProperty('summary');

    // Changing it leaves the brief alone, and the other way round.
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { description: 'Ship the pricing page.' } });
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { summary: 'The site, the blog and the docs' } });
    expect(await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).toMatchObject({ summary: 'The site, the blog and the docs', description: 'Ship the pricing page.' });
    expect((await call(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { summary: 'x'.repeat(256) } })).status).toBe(400);
    // One line: a line break inside it is refused, while ones at the ends are trimmed away.
    expect((await call(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { summary: 'The site\nand the blog' } })).status).toBe(400);
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { summary: 'The site and the blog\n' } });
    expect((await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).summary).toBe('The site and the blog');
    await ok(`/api/w/${ws}/projects/${made.id}`, { method: 'PATCH', token: owner, body: { summary: '' } });
    expect((await ok(`/api/w/${ws}/projects/${made.id}`, { token: owner })).summary).toBe('');

    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pricing page', projectId: made.id } });
    const agent = await mcpClient(ws, (await connectAgent(ws, owner, 'Claude')).token);
    await agent.mustTool('update_project', { projectId: made.id, summary: 'Everything on acme.test' });
    expect(await agent.mustTool('get_project', { projectId: made.id })).toMatchObject({ summary: 'Everything on acme.test', description: 'Ship the pricing page.' });
    expect((await agent.mustTool('get_task', { taskId: task.ref })).project).toMatchObject({ summary: 'Everything on acme.test' });
    expect(await agent.mustTool('create_project', { name: 'Docs', summary: 'Guides and the API reference' })).toMatchObject({ summary: 'Guides and the API reference' });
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
