import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE, bootstrap, call, connectAgent, consentPage, mcpClient, ok, pkce, registerClient, authorizeParams } from './helpers';

const GROK_URL = 'https://bots.grok.test/routines/rt_7/webhook';

/** A Grok Bot routine webhook behind globalThis.fetch that records what Helmspace sends. */
function grokWebhook() {
  const real = globalThis.fetch;
  const sent: any[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${BASE}/`)) return real(input, init);
    if (url !== GROK_URL) throw new TypeError('connection refused');
    sent.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(null, { status: 202 });
  });
  return sent;
}

afterEach(() => vi.restoreAllMocks());

/** Grok Bot connected as Ghostwriter, with Researcher added under the same sign-in. */
async function grokWithResearcher() {
  const { ws, owner, ownerActorId } = await bootstrap();
  const root = await connectAgent(ws, owner, 'Ghostwriter', 'grokbot');
  const added = await ok(`/api/w/${ws}/agents/${root.agentId}/agents`, { token: owner, body: { name: 'Researcher' } }) as { agentId: string; actorId: string };
  return { ws, owner, ownerActorId, root, added };
}

describe('One app sign-in, several agents', () => {
  it('lists an added agent under the agent that holds the sign-in', async () => {
    const { ws, owner, root, added } = await grokWithResearcher();
    const list = await ok(`/api/w/${ws}/agents`, { token: owner }) as any[];
    expect(list.map((a) => [a.display_name, a.app, a.connectionId])).toEqual([
      ['Ghostwriter', 'grokbot', null],
      ['Researcher', 'grokbot', root.agentId],
    ]);
    // Assignable like any agent of yours.
    const actors = await ok(`/api/w/${ws}/actors`, { token: owner }) as any[];
    expect(actors.some((a) => a.id === added.actorId && a.kind === 'agent')).toBe(true);
  });

  it('acts as the agent a call names, and as the sign-in’s own agent when it names none', async () => {
    const { ws, owner, root, added } = await grokWithResearcher();
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Find blocked llms.txt links', assigneeIds: [added.actorId] } });
    const { mustTool, tool } = await mcpClient(ws, root.token);

    expect((await mustTool('get_my_work')).assigned).toEqual([]);
    expect((await mustTool('get_my_work', { agent: 'Researcher' })).assigned.map((t: any) => t.ref)).toEqual(['MKT-1']);

    // The name is matched without case, and the work is signed by that agent.
    await mustTool('add_comment', { agent: 'researcher', taskId: 'MKT-1', body: 'Scanning 220 domains.' });
    const activity = await ok(`/api/w/${ws}/tasks/MKT-1/activity`, { token: owner }) as any;
    expect(activity.items.find((i: any) => i.type === 'commented').actor.id).toBe(added.actorId);

    const unknown = await tool('get_my_work', { agent: 'Writer' });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('No agent called “Writer”');
    expect(unknown.text).toContain('Ghostwriter, Researcher');
  });

  it('keeps answering to the first name after a rename, so its instructions still work', async () => {
    const { ws, owner, root, added } = await grokWithResearcher();
    await ok(`/api/w/${ws}/agents/${added.agentId}`, { method: 'PATCH', token: owner, body: { name: 'Research desk' } });
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Scan', assigneeIds: [added.actorId] } });
    const { mustTool } = await mcpClient(ws, root.token);
    expect((await mustTool('get_my_work', { agent: 'Researcher' })).assigned).toHaveLength(1);
    expect((await mustTool('get_my_work', { agent: 'Research desk' })).assigned).toHaveLength(1);
  });

  it('takes one name once per sign-in, and agents only on the agent that holds it', async () => {
    const { ws, owner, root, added } = await grokWithResearcher();
    const again = await call(`/api/w/${ws}/agents/${root.agentId}/agents`, { token: owner, body: { name: 'researcher' } });
    expect(again.status).toBe(409);
    const asRoot = await call(`/api/w/${ws}/agents/${root.agentId}/agents`, { token: owner, body: { name: 'Ghostwriter' } });
    expect(asRoot.status).toBe(409);
    const underAdded = await call(`/api/w/${ws}/agents/${added.agentId}/agents`, { token: owner, body: { name: 'Editor' } });
    expect(underAdded.status).toBe(400);
    // A rename can't take another agent's name either, or calls naming it could reach the wrong one.
    const rename = (id: string, name: string) => call(`/api/w/${ws}/agents/${id}`, { method: 'PATCH', token: owner, body: { name } });
    expect((await rename(added.agentId, 'ghostwriter')).status).toBe(409);
    expect((await rename(root.agentId, ' Researcher ')).status).toBe(409);
    expect((await rename(added.agentId, '   ')).status).toBe(400);
    expect((await rename(added.agentId, 'Researcher')).status).toBe(200);
  });

  it('removes an added agent on its own, and every added agent with the app', async () => {
    const { ws, owner, root, added } = await grokWithResearcher();
    await ok(`/api/w/${ws}/agents/${added.agentId}`, { method: 'DELETE', token: owner });
    const { mustTool, tool } = await mcpClient(ws, root.token);
    await mustTool('get_my_work');
    expect((await tool('get_my_work', { agent: 'Researcher' })).isError).toBe(true);

    const writer = await ok(`/api/w/${ws}/agents/${root.agentId}/agents`, { token: owner, body: { name: 'Writer' } }) as { agentId: string };
    await ok(`/api/w/${ws}/agents/${root.agentId}`, { method: 'DELETE', token: owner });
    const list = await ok(`/api/w/${ws}/agents`, { token: owner }) as any[];
    expect(list.map((a) => a.id)).not.toContain(writer.agentId);
    expect((await call(`/mcp/${ws}`, { token: root.token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(401);
  });

  it('offers only the agents that hold a sign-in when an app connects again', async () => {
    const { ws, owner } = await grokWithResearcher();
    const client = await registerClient('Grok Bot');
    const { challenge } = await pkce();
    const page = await consentPage(owner, authorizeParams(ws, client.client_id, challenge));
    expect(page.html).toContain('Ghostwriter');
    expect(page.html).not.toContain('Researcher');
  });

  it('names the agent in its wake-ups, and its check-in counts for it', async () => {
    const sent = grokWebhook();
    const { ws, owner, root, added } = await grokWithResearcher();
    await ok(`/api/w/${ws}/agents/${added.agentId}/wakeup`, { method: 'PUT', token: owner, body: { url: GROK_URL, key: 'grk_test_key' } });
    expect(sent[0].text).toContain('passing agent: "Researcher"');

    const { mustTool } = await mcpClient(ws, root.token);
    await mustTool('get_my_work', { agent: 'Researcher' });
    const list = await ok(`/api/w/${ws}/agents`, { token: owner }) as any[];
    const researcher = list.find((a) => a.id === added.agentId);
    expect(researcher.wakeup.checkedInAt).toBeGreaterThan(0);
    expect(researcher.last_seen_at).toBeGreaterThan(0);
  });
});
