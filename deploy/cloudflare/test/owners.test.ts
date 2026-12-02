import { describe, expect, it } from 'vitest';
import { bootstrap, call, connectAgent, mcpClient, ok, signIn } from './helpers';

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
