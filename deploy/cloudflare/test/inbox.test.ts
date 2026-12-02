import { describe, expect, it } from 'vitest';
import { bootstrap, connectAgent, mcpClient, ok } from './helpers';

describe('Inbox counts', () => {
  it('counts unread by task, however many updates a task has', async () => {
    const { ws, owner, ownerActorId } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude', 'claude');
    const { client, mustTool } = await mcpClient(ws, agent.token);
    try {
      await mustTool('create_task', { title: 'Draft the thread', assigneeIds: [ownerActorId] });
      await mustTool('add_comment', { taskId: 'MKT-1', body: `@[actor:${ownerActorId}] first draft is up` });
      await mustTool('add_comment', { taskId: 'MKT-1', body: `@[actor:${ownerActorId}] and a shorter one` });
      await mustTool('create_task', { title: 'Second task', assigneeIds: [ownerActorId] });
    } finally {
      await client.close();
    }
    expect((await ok(`/api/w/${ws}/inbox`, { token: owner })).filter((e: any) => !e.read)).toHaveLength(4);
    expect((await ok(`/api/w/${ws}/counts`, { token: owner })).inboxUnread).toBe(2);
  });
});
