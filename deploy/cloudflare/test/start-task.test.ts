import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok } from './helpers';

describe('start_task', () => {
  it('moves a task to Running with a note, only when asked, and leaves a raised hand with the person', async () => {
    const { ws, owner } = await bootstrap();
    const claude = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Draft the post', assigneeIds: [claude.actorId] } });
    const { client, mustTool } = await mcpClient(ws, claude.token);

    // Reading and commenting say nothing about starting.
    await mustTool('get_task', { taskId: task.ref });
    await mustTool('add_comment', { taskId: task.ref, body: 'Looking at the brief.' });
    expect((await ok(`/api/w/${ws}/tasks/${task.ref}`, { token: owner })).status).toBe('todo');

    const started = await mustTool('start_task', { taskId: task.ref, note: 'Reading the brief' }) as any;
    expect(started).toMatchObject({ status: 'in_progress', statusNote: 'Reading the brief' });
    // Again is fine: still Running, the note unchanged.
    expect(await mustTool('start_task', { taskId: task.ref }) as any).toMatchObject({ status: 'in_progress', statusNote: 'Reading the brief' });

    await mustTool('request_review', { taskId: task.ref, message: 'Which hook?' });
    const res = await client.callTool({ name: 'start_task', arguments: { taskId: task.ref } }) as any;
    expect(res.isError).toBe(true);
    // Its person confirms sending it back (in their chat app); an app that can't ask gets the link to hand them.
    expect(res.content[0].text).toMatch(/^review_required: Send [A-Z]+-\d+ “.+” back to work\? It is waiting for a person to answer\. This is for your person to confirm: ask them, or give them this link: http\S+\/t\/[A-Z]+-\d+$/);

    // Any task its person can see, not only its own.
    const other = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Not assigned to it' } });
    expect(await mustTool('start_task', { taskId: other.ref }) as any).toMatchObject({ status: 'in_progress' });
    await client.close();

    // A parked task, or a closed one, is not the agent's to start.
    const parkedOwn = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Later', status: 'backlog', assigneeIds: [claude.actorId] } });
    const doneOwn = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Shipped', status: 'done', assigneeIds: [claude.actorId] } });
    const again = await mcpClient(ws, claude.token);
    for (const [t, msg] of [[parkedOwn, /parked in the backlog/], [doneOwn, /This task is done\. A person reopens it/]] as const) {
      const r = await again.client.callTool({ name: 'start_task', arguments: { taskId: t.ref } }) as any;
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(msg);
    }
    // Its sub-tasks start parked too, unless asked otherwise.
    expect((await again.mustTool('create_subtask', { parentTaskId: parkedOwn.ref, title: 'Part one' }) as any).status).toBe('backlog');
    expect((await again.mustTool('create_subtask', { parentTaskId: parkedOwn.ref, title: 'Part two', status: 'todo' }) as any).status).toBe('todo');
    await again.client.close();

    // People can park a task in the backlog and queue it again.
    expect((await ok(`/api/w/${ws}/tasks/${other.id}`, { method: 'PATCH', token: owner, body: { status: 'backlog' } })).status).toBe('backlog');
    expect((await ok(`/api/w/${ws}/tasks?status=open`, { token: owner })).tasks.some((t: any) => t.id === other.id)).toBe(true);
    expect((await call(`/api/w/${ws}/tasks/${other.id}`, { method: 'PATCH', token: owner, body: { status: 'parked' } })).status).toBe(400);
  });
});
