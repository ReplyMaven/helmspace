import { describe, expect, it } from 'vitest';
import { bootstrap, call, ok, signIn, upload } from './helpers';

/** A task with a sub-task (and one under that), a comment with a mention and files, and the people involved. */
async function setup() {
  const base = await bootstrap();
  const { ws, owner, ownerActorId } = base;
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch page', description: 'The **new** launch page.', assigneeIds: [ownerActorId], criteria: ['Copy approved'] } });
  const sub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Hero image', parentTaskId: task.id } });
  const subsub = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Pick a photo', parentTaskId: sub.id } });
  const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Unrelated secret plan' } });
  const file = await upload(ws, owner, task.id, 'draft.txt', 'text/plain', 'hello');
  await ok(`/api/w/${ws}/tasks/${task.id}/comments`, { token: owner, body: { body: `First draft, @[actor:${ownerActorId}] to review`, attachmentIds: [file.id] } });
  await upload(ws, owner, task.id, 'brief.txt', 'text/plain', 'brief');
  const view = (path: string) => call(`/api/share/${path}`);
  return { ...base, task, sub, subsub, other, view };
}

const tokenOf = (url: string) => new URL(url).pathname.split('/')[2]!;

describe('public links', () => {
  it('shows a shared task and its sub-tasks to anyone with the link, read-only and without emails', async () => {
    const s = await setup();
    const shared = await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} });
    expect(shared).toMatchObject({ active: true, createdBy: { name: 'Olivia' } });
    expect(shared.url).toMatch(/^https:\/\/helmspace\.test\/s\/[A-Za-z0-9_-]{32}$/);
    // Sharing again is the same link.
    expect((await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} })).url).toBe(shared.url);
    const token = tokenOf(shared.url);

    const r = await s.view(token);
    expect(r.status).toBe(200);
    expect(r.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(r.json).toMatchObject({
      workspace: { name: 'Acme Marketing', slug: s.ws },
      root: { ref: s.task.ref, title: 'Launch page' },
      task: {
        ref: s.task.ref, title: 'Launch page', description: 'The **new** launch page.', status: 'todo', parent: null,
        criteria: [{ text: 'Copy approved', met: false }], assignees: [{ name: 'Olivia', kind: 'user' }],
        subtasks: [{ ref: s.sub.ref, title: 'Hero image', status: 'todo' }],
        files: [{ filename: 'brief.txt' }],
      },
      messages: [{ hand: false, author: { name: 'Olivia' }, files: [{ filename: 'draft.txt' }] }],
      people: [{ id: s.ownerActorId, name: 'Olivia' }],
    });
    expect(r.json.task.files[0].url).toMatch(/\/files\/.+sig=/);
    const text = JSON.stringify(r.json);
    expect(text).not.toContain('owner@acme.test');
    expect(text).not.toContain('Unrelated secret plan');

    // Sub-tasks at any depth open through the same link; nothing else does.
    const sub = await s.view(`${token}/${s.sub.ref}`);
    expect(sub.json.task).toMatchObject({ title: 'Hero image', parent: { ref: s.task.ref }, subtasks: [{ title: 'Pick a photo' }] });
    expect((await s.view(`${token}/${s.subsub.ref.toLowerCase()}`)).json.task.title).toBe('Pick a photo');
    expect((await s.view(`${token}/${s.other.ref}`)).status).toBe(404);
    expect((await s.view(`${token}/MKT-99999`)).status).toBe(404);
    expect((await s.view('not-a-real-token-but-long-enough')).status).toBe(404);
  });

  it('never shows an email address, not even one typed into a name, the brief or a comment', async () => {
    const s = await setup();
    await ok('/api/me', { method: 'PATCH', token: s.owner, body: { name: 'olivia.park@acme.test' } });
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}`, { method: 'PATCH', token: s.owner, body: { description: 'Questions to press@acme.test' } });
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/comments`, { token: s.owner, body: { body: 'Send it to [the client](mailto:dana.lee+work@client.co.uk) or dana@client.io' } });
    const shared = await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} });
    const r = await s.view(tokenOf(shared.url));
    const text = JSON.stringify(r.json);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(r.json.task.description).toBe('Questions to (email hidden)');
    expect(r.json.messages.at(-1).body).toBe('Send it to [the client](#) or (email hidden)');
    expect(r.json.task.assignees[0].name).toBe('(email hidden)');
  });

  it('never shows what is above the shared task', async () => {
    const s = await setup();
    const shared = await ok(`/api/w/${s.ws}/tasks/${s.sub.id}/share`, { token: s.owner, body: {} });
    const token = tokenOf(shared.url);
    const r = await s.view(token);
    expect(r.json.task).toMatchObject({ title: 'Hero image', parent: null });
    expect((await s.view(`${token}/${s.task.ref}`)).status).toBe(404);
    // In the app, a sub-task says its parent's link shows it.
    const leaf = await ok(`/api/w/${s.ws}/tasks/${s.subsub.ref}`, { token: s.owner });
    expect(leaf).toMatchObject({ share: null, sharedThrough: { ref: s.sub.ref } });
  });

  it('stops working when turned off, and a new link is a new secret', async () => {
    const s = await setup();
    const first = await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} });
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { method: 'DELETE', token: s.owner });
    expect((await s.view(tokenOf(first.url))).status).toBe(404);
    expect((await ok(`/api/w/${s.ws}/tasks/${s.task.ref}`, { token: s.owner })).share).toBeNull();
    const second = await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} });
    expect(second.url).not.toBe(first.url);
    const thread = (await ok(`/api/w/${s.ws}/tasks/${s.task.ref}/activity`, { token: s.owner })).items as any[];
    expect(thread.map((i) => i.type).filter((t) => t.startsWith('task_') && t.includes('share'))).toEqual(['task_shared', 'task_unshared', 'task_shared']);

    // Deleting the task kills its link.
    await ok(`/api/w/${s.ws}/tasks/${s.task.id}`, { method: 'DELETE', token: s.owner });
    expect((await s.view(tokenOf(second.url))).status).toBe(404);
  });

  it('lets an admin turn public links off for the workspace, and back on', async () => {
    const s = await setup();
    const shared = await ok(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: s.owner, body: {} });
    await ok(`/api/w/${s.ws}/settings`, { method: 'PATCH', token: s.owner, body: { publicLinks: false } });
    expect((await s.view(tokenOf(shared.url))).status).toBe(404);
    expect((await call(`/api/w/${s.ws}/tasks/${s.other.id}/share`, { token: s.owner, body: {} })).status).toBe(403);
    expect((await ok(`/api/w/${s.ws}/tasks/${s.task.ref}`, { token: s.owner })).share).toMatchObject({ active: false });
    await ok(`/api/w/${s.ws}/settings`, { method: 'PATCH', token: s.owner, body: { publicLinks: true } });
    expect((await s.view(tokenOf(shared.url))).status).toBe(200);
  });

  it('lets members share what they can see, and nothing in a private project they are not in', async () => {
    const s = await setup();
    await ok(`/api/w/${s.ws}/invites`, { token: s.owner, body: { email: 'sam@acme.test' } });
    const sam = await signIn('sam@acme.test', 'Sam');
    const mine = await ok(`/api/w/${s.ws}/projects`, { token: s.owner, body: { name: 'Board deck', private: true } });
    const hidden = await ok(`/api/w/${s.ws}/tasks`, { token: s.owner, body: { title: 'Board numbers', projectId: mine.id } });
    expect((await call(`/api/w/${s.ws}/tasks/${hidden.id}/share`, { token: sam, body: {} })).status).toBe(404);
    expect((await call(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { token: sam, body: {} })).status).toBe(200);
    // Signed out, nobody can make one.
    expect((await call(`/api/w/${s.ws}/tasks/${s.task.id}/share`, { body: {} })).status).toBe(401);
  });
});
