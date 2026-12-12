import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { sentMail } from '../src';
import { bootstrap, call, connectAgent, mcpClient, ok, setNow, settle, signIn, T0, upload } from './helpers';

// 1x1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function setup() {
  const { ws, owner, ownerActorId } = await bootstrap();
  const agent = await connectAgent(ws, owner, 'Claude');
  const mcp = await mcpClient(ws, agent.token);
  return { ws, owner, ownerActorId, agent, mcp };
}

describe('files and comments', () => {
  it("cannot attach someone else's file to your comment (and then delete it with the comment)", async () => {
    const { ws, owner, agent, mcp } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Contract', assigneeIds: [agent.actorId] } });
    const file = await upload(ws, owner, t.ref, 'contract.txt', 'text/plain', 'terms');
    const r = await mcp.tool('add_comment', { taskId: t.ref, body: 'see', attachmentIds: [file.id] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^invalid:/);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM comments').first<{ n: number }>())!.n).toBe(0);
    expect((await env.DB.prepare('SELECT comment_id FROM attachments WHERE id = ?').bind(file.id).first<{ comment_id: string | null }>())!.comment_id).toBeNull();
  });

  it('cleans file names, answers bad ranges with 416, and can force a download', async () => {
    const { ws, owner } = await setup();
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Files' } });
    const f = await upload(ws, owner, t.ref, 'invoice‮fdp.exe', 'text/plain', '0123456789');
    expect(f.filename).toBe('invoicefdp.exe');
    const path = f.url.replace('https://helmspace.test', '');
    const range = (h: string) => SELF.fetch(`https://helmspace.test${path}`, { headers: { Range: h } });
    expect((await range('bytes=500-600')).status).toBe(416);
    expect((await range('bytes=8-3')).status).toBe(416);
    const tail = await range('bytes=-3');
    expect(tail.status).toBe(206);
    expect(await tail.text()).toBe('789');
    const big = await range('bytes=5-999');
    expect(big.headers.get('Content-Range')).toBe('bytes 5-9/10');
    expect(await big.text()).toBe('56789');
    const dl = await SELF.fetch(`https://helmspace.test${path}&download=1`);
    expect(dl.headers.get('Content-Disposition')).toMatch(/^attachment/);
  });

  it('counts a repeated mention once and tells newly mentioned people about edits', async () => {
    const { ws, owner, ownerActorId, mcp } = await setup();
    const t = await mcp.mustTool('create_task', { title: 'Mentions', assigneeIds: ['me'] });
    const mentions = async () => (await ok(`/api/w/${ws}/inbox`, { token: owner })).filter((i: any) => i.reason === 'mentioned').length;
    // 21 copies of one id are one mention, under the cap of 20.
    await mcp.mustTool('add_comment', { taskId: t.ref, body: Array.from({ length: 21 }, () => `@[actor:${ownerActorId}]`).join(' ') });
    expect(await mentions()).toBe(1);
    const c = await mcp.mustTool('add_comment', { taskId: t.ref, body: 'draft' });
    await mcp.mustTool('edit_comment', { commentId: c.commentId, body: `ping @[actor:${ownerActorId}]` });
    expect(await mentions()).toBe(2);
  });
});

describe('review flow', () => {
  it('notifies only people still in the workspace, and a reassign answers the review', async () => {
    const { ws, owner, ownerActorId, agent, mcp } = await setup();
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test');
    const mayaActor = (await ok(`/api/w/${ws}`, { token: maya })).you.actorId;
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Post', assigneeIds: [agent.actorId, mayaActor] } });
    const statusBefore = (await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).status;
    const members = await ok(`/api/w/${ws}/members`, { token: owner });
    await ok(`/api/w/${ws}/members/${members.find((m: any) => m.email === 'maya@acme.test').id}`, { method: 'DELETE', token: owner });
    await mcp.mustTool('request_review', { taskId: t.ref, message: 'Ready' });
    // Maya left, so the creator (the owner) hears about it.
    expect((await ok(`/api/w/${ws}/inbox`, { token: owner })).map((i: any) => i.reason)).toEqual(['needs_attention']);
    // The owner answers by assigning themselves: the task goes back to its earlier status and the agent is told.
    await ok(`/api/w/${ws}/tasks/${t.ref}/assign`, { token: owner, body: { actorIds: [ownerActorId] } });
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).status).toBe(statusBefore);
    const work = await mcp.mustTool('get_my_work', {});
    expect(work.unread.some((u: any) => u.reason === 'review_answered')).toBe(true);
  });

  it('a reply that answers a raised hand logs the answer, not a separate status change', async () => {
    const { ws, owner, mcp } = await setup();
    const t = await mcp.mustTool('create_task', { title: 'Draft', assigneeIds: ['me'] });
    await mcp.mustTool('update_task', { taskId: t.ref, status: 'in_progress' });
    await mcp.mustTool('request_review', { taskId: t.ref, message: 'Ready?' });
    await ok(`/api/w/${ws}/tasks/${t.ref}/comments`, { token: owner, body: { body: 'Yes' } });
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).status).toBe('in_progress');
    const items = (await ok(`/api/w/${ws}/tasks/${t.ref}/activity?limit=90`, { token: owner })).items;
    const after = items.slice(items.findIndex((i: any) => i.type === 'review_requested') + 1);
    expect(after.map((i: any) => i.type)).toEqual(['commented', 'review_answered']);
    expect(after[1].payload).toEqual({ status: { from: 'needs_attention', to: 'in_progress' } });
  });

  it('an agent cannot archive a task that waits for a person, and its finished work comes back for review', async () => {
    const { ws, owner, mcp } = await setup();
    const t = await mcp.mustTool('create_task', { title: 'Mine', assigneeIds: ['me'] });
    await mcp.mustTool('request_review', { taskId: t.ref, message: 'Look' });
    const r = await mcp.tool('archive_task', { taskId: t.ref });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^review_required:/);
    await ok(`/api/w/${ws}/tasks/${t.ref}/comments`, { token: owner, body: { body: 'Go ahead' } });
    await mcp.mustTool('update_task', { taskId: t.ref, status: 'done' });
    const inbox = await ok(`/api/w/${ws}/inbox`, { token: owner });
    expect(inbox[0]).toMatchObject({ reason: 'needs_attention', finished: true });
  });

});

describe('limits and lists', () => {
  it('keeps idempotency keys per tool', async () => {
    const { mcp } = await setup();
    const t = await mcp.mustTool('create_task', { title: 'K', assigneeIds: ['me'], idempotencyKey: 'same' });
    const done = await mcp.mustTool('complete_task', { taskId: t.ref, idempotencyKey: 'same' });
    expect(done.status).toBe('needs_attention');
  });

  it('holds the write quota of 120 a minute against parallel requests', async () => {
    // A fixed clock keeps all 130 calls in one minute.
    setNow(T0);
    const { mcp } = await setup();
    const results = await Promise.all(Array.from({ length: 130 }, (_, i) => mcp.tool('create_task', { title: `T${i}`, assigneeIds: ['me'] })));
    expect(results.filter((r) => !r.isError)).toHaveLength(120);
    expect(results.filter((r) => r.isError && /^rate_limited:/.test(r.text))).toHaveLength(10);
  });

  it('pages through tasks that share a sort key, lists more than 99 at once, and marks many read', async () => {
    const { ws, owner } = await setup();
    for (let i = 0; i < 6; i++) await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: `T${i}` } });
    await env.DB.prepare("UPDATE tasks SET sort_key = 'same'").run();
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 10; i++) {
      const page = await ok(`/api/w/${ws}/tasks?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token: owner });
      seen.push(...page.tasks.map((t: any) => t.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(6);
    // 150 tasks in one list call (D1 allows 100 bound values per statement).
    const stmts = Array.from({ length: 144 }, (_, i) => env.DB.prepare(`INSERT INTO tasks (id, workspace_id, number, title, description_md, status, priority, sort_key, created_by_actor_id, created_at, updated_at)
      SELECT ?, workspace_id, ?, 'x', '', 'todo', 0, ?, created_by_actor_id, 0, 0 FROM tasks LIMIT 1`).bind(`bulk-${i}`, 1000 + i, `k${String(i).padStart(4, '0')}`));
    await env.DB.batch(stmts);
    const big = await ok(`/api/w/${ws}/tasks?limit=150`, { token: owner });
    expect(big.tasks).toHaveLength(150);
    const ids = Array.from({ length: 150 }, (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect((await call(`/api/w/${ws}/inbox/read`, { token: owner, body: { itemIds: ids } })).status).toBe(200);
  });

  it('puts urgent work first in get_my_work even past the limit', async () => {
    const { mcp } = await setup();
    for (let i = 0; i < 4; i++) await mcp.mustTool('create_task', { title: `No priority ${i}`, assigneeIds: ['me'] });
    await mcp.mustTool('create_task', { title: 'Urgent', priority: 1, assigneeIds: ['me'] });
    const work = await mcp.mustTool('get_my_work', { limit: 2 });
    expect(work.assigned[0].title).toBe('Urgent');
  });

  it('lets agents see images they are given', async () => {
    const { ws, owner, mcp, client } = await setup().then(async (x) => ({ ...x, client: x.mcp.client }));
    const t = await mcp.mustTool('create_task', { title: 'Look', assigneeIds: ['me'] });
    const img = await upload(ws, owner, t.ref, 'dot.png', 'image/png', Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0)));
    const res: any = await client.callTool({ name: 'get_attachment', arguments: { attachmentId: img.id } });
    expect(res.content.some((c: any) => c.type === 'image' && c.mimeType === 'image/png' && c.data === PNG)).toBe(true);
  });
});

describe('input checks', () => {
  it('rejects non-hex colors, non-object bodies, and matches labels without regard to case', async () => {
    const { ws, owner } = await setup();
    expect((await call(`/api/w/${ws}/labels`, { token: owner, body: { name: 'x', color: 'url(//evil.example/p)' } })).status).toBe(400);
    expect((await call(`/api/w/${ws}/projects`, { token: owner, body: { name: 'x', color: 'red' } })).status).toBe(400);
    expect((await call(`/api/w/${ws}/members/x`, { method: 'PATCH', token: owner, raw: 'null', headers: { 'Content-Type': 'application/json' } })).status).toBe(400);
    await ok(`/api/w/${ws}/labels`, { token: owner, body: { name: 'LinkedIn' } });
    await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'a', labels: ['linkedin', 'LINKEDIN'] } });
    expect(await ok(`/api/w/${ws}/labels`, { token: owner })).toHaveLength(1);
    expect((await call(`/api/w/${ws}/labels`, { token: owner, body: { name: 'linkedIN' } })).status).toBe(409);
  });

  it('does not email a code after an invite is withdrawn', async () => {
    const { ws, owner } = await setup();
    const mailsToGone = async () => {
      await settle();
      return sentMail.filter((m) => m.to === 'gone@acme.test').length;
    };
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'gone@acme.test' } });
    expect(await mailsToGone()).toBe(1);
    const inv = await ok(`/api/w/${ws}/invites`, { token: owner });
    await ok(`/api/w/${ws}/invites/${inv[0].id}`, { method: 'DELETE', token: owner });
    await ok('/api/auth/code', { body: { email: 'gone@acme.test' } });
    // Only the invite itself went out.
    expect(await mailsToGone()).toBe(1);
  });
});
