import { describe, expect, it } from 'vitest';
import { call, ok, sessionFrom } from './helpers';

async function setUp(starterTasks?: boolean) {
  const res = await call('/api/setup', {
    body: { setupCode: 'test-setup-code-0001', workspaceName: 'Acme Marketing', key: 'MKT', email: 'owner@acme.test', name: 'Olivia', ...(starterTasks === undefined ? {} : { starterTasks }) },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  const owner = sessionFrom(res.headers);
  const ws = res.json.slug as string;
  const info = await ok(`/api/w/${ws}`, { token: owner });
  return { owner, ws, ownerActorId: info.you.actorId as string };
}

describe('Starter tasks', () => {
  it('a new workspace starts with tasks assigned to its owner, created by the system', async () => {
    const { owner, ws, ownerActorId } = await setUp(true);
    const { tasks } = await ok(`/api/w/${ws}/tasks`, { token: owner });
    expect(tasks.map((t: any) => t.ref).sort()).toEqual(['MKT-1', 'MKT-2', 'MKT-3', 'MKT-4']);
    for (const t of tasks) expect(t.assignees.map((a: any) => a.id)).toEqual([ownerActorId]);
    // The system actor isn't a teammate: it can't be assigned.
    const { createdBy } = await ok(`/api/w/${ws}/tasks/MKT-1`, { token: owner });
    expect(createdBy).toMatchObject({ id: expect.any(String), kind: 'system' });
    expect((await ok(`/api/w/${ws}/actors`, { token: owner })).map((a: any) => a.id)).not.toContain(createdBy.id);
  });

  it('only when asked for', async () => {
    const { owner, ws } = await setUp();
    expect((await ok(`/api/w/${ws}/tasks`, { token: owner })).tasks).toEqual([]);
  });
});
