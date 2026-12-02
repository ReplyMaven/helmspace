import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE, bootstrap, call, connectAgent, mcpClient, ok, settle, signIn } from './helpers';

const REPO = 'Acme/site';

async function hexHmac(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return `sha256=${Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** A workspace with GitHub connected, and a way to post signed deliveries to its webhook. */
async function connected(settings: Record<string, unknown> = {}) {
  const base = await bootstrap();
  const s = await ok(`/api/w/${base.ws}/github`, { method: 'PUT', token: base.owner, body: settings });
  expect(s.connected).toBe(true);
  const path = new URL(s.webhookUrl).pathname;
  const deliver = async (event: string, payload: unknown, secret = s.secret as string) => {
    const body = JSON.stringify(payload);
    return call(path, { raw: body, headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': event, 'X-Hub-Signature-256': await hexHmac(secret, body) } });
  };
  const task = async (title: string, extra: Record<string, unknown> = {}) => ok(`/api/w/${base.ws}/tasks`, { token: base.owner, body: { title, ...extra } });
  const detail = (ref: string) => ok(`/api/w/${base.ws}/tasks/${ref}`, { token: base.owner });
  const activity = async (ref: string) => (await ok(`/api/w/${base.ws}/tasks/${ref}/activity`, { token: base.owner })).items as any[];
  return { ...base, settings: s, path, deliver, task, detail, activity };
}

const pr = (number: number, o: { title?: string; body?: string; branch?: string; state?: 'open' | 'closed'; merged?: boolean; draft?: boolean; action?: string } = {}) => ({
  action: o.action ?? 'opened',
  pull_request: {
    number, title: o.title ?? `PR ${number}`, body: o.body ?? null, state: o.state ?? 'open', draft: o.draft ?? false, merged: o.merged ?? false,
    merged_at: o.merged ? '2026-06-01T12:00:00Z' : null, head: { ref: o.branch ?? `branch-${number}` }, html_url: `https://github.com/${REPO}/pull/${number}`,
  },
  repository: { full_name: REPO },
  sender: { login: 'octocat' },
});

/** Stands in for api.github.com; every other outside address refuses the connection. */
function githubApi(items: Record<string, unknown>, tokenOk = 'ghp_valid') {
  const real = globalThis.fetch;
  const hits: { url: string; auth: string | null }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(`${BASE}/`)) return real(input, init);
    if (!url.startsWith('https://api.github.com/')) throw new TypeError('connection refused');
    const auth = new Headers(init?.headers).get('authorization');
    hits.push({ url, auth });
    if (url === 'https://api.github.com/rate_limit') return auth === `Bearer ${tokenOk}` ? Response.json({}) : Response.json({ message: 'Bad credentials' }, { status: 401 });
    const path = new URL(url).pathname;
    return path in items ? Response.json(items[path]) : Response.json({ message: 'Not Found' }, { status: 404 });
  });
  return hits;
}

afterEach(() => vi.restoreAllMocks());

describe('GitHub settings', () => {
  it('lets admins connect, and shows members the connection without its secret', async () => {
    const { ws, owner } = await bootstrap();
    expect((await ok(`/api/w/${ws}/github`, { token: owner })).connected).toBe(false);
    await ok(`/api/w/${ws}/invites`, { token: owner, body: { email: 'maya@acme.test' } });
    const maya = await signIn('maya@acme.test', 'Maya');
    expect((await call(`/api/w/${ws}/github`, { method: 'PUT', token: maya, body: {} })).status).toBe(403);

    const s = await ok(`/api/w/${ws}/github`, { method: 'PUT', token: owner, body: {} });
    const info = await ok(`/api/w/${ws}`, { token: owner });
    expect(s).toMatchObject({ connected: true, webhookUrl: `${BASE}/api/github/${info.id}`, hasToken: false, closeOnMerge: true, lastDeliveryAt: null });
    expect(s.secret).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(await ok(`/api/w/${ws}/github`, { token: maya })).toMatchObject({ connected: true, secret: null });

    const rotated = await ok(`/api/w/${ws}/github/rotate`, { token: owner, body: {} });
    expect(rotated.secret).not.toBe(s.secret);
    await ok(`/api/w/${ws}/github`, { method: 'DELETE', token: owner });
    expect((await ok(`/api/w/${ws}/github`, { token: owner })).connected).toBe(false);
  });

  it('checks a token with GitHub before keeping it, and never sends it back', async () => {
    const { ws, owner } = await bootstrap();
    githubApi({});
    const bad = await call(`/api/w/${ws}/github`, { method: 'PUT', token: owner, body: { token: 'ghp_nope' } });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/didn’t accept/);
    const s = await ok(`/api/w/${ws}/github`, { method: 'PUT', token: owner, body: { token: 'Bearer ghp_valid' } });
    expect(s.hasToken).toBe(true);
    expect(JSON.stringify(s)).not.toContain('ghp_valid');
    expect((await ok(`/api/w/${ws}/github`, { method: 'PUT', token: owner, body: { token: null } })).hasToken).toBe(false);
  });
});

describe('GitHub webhook', () => {
  it('refuses deliveries without the workspace’s signature, and records the ones it takes', async () => {
    const g = await connected();
    const limits = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM rate_limits').first<{ n: number }>())!.n;
    const before = await limits();
    expect((await g.deliver('ping', { zen: 'Keep it logically awesome.' }, 'wrong-secret')).status).toBe(401);
    // Refused deliveries don't count against the workspace's allowance.
    expect(await limits()).toBe(before);
    const unsigned = await call(g.path, { raw: '{}', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping' } });
    expect(unsigned.status).toBe(401);
    expect((await call('/api/github/no-such-workspace', { raw: '{}', headers: { 'X-GitHub-Event': 'ping' } })).status).toBe(404);

    expect((await g.deliver('ping', { zen: 'Keep it logically awesome.' })).json).toEqual({ ok: true, ignored: 'ping' });
    // GitHub's default content type: the JSON in a form field.
    const form = `payload=${encodeURIComponent(JSON.stringify({ zen: 'Design for failure.' }))}`;
    const formed = await call(g.path, { raw: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': await hexHmac(g.settings.secret, form) } });
    expect(formed.json).toEqual({ ok: true, ignored: 'ping' });
    const s = await ok(`/api/w/${g.ws}/github`, { token: g.owner });
    expect(s.lastEvent).toBe('ping');
    expect(s.lastDeliveryAt).toBeGreaterThan(0);
  });

  it('links a pull request to the tasks it names, and marks the task done when it merges', async () => {
    const g = await connected();
    const t = await g.task('Fix the login page');
    const other = await g.task('Write the changelog');
    const opened = await g.deliver('pull_request', pr(7, { title: `Fix login (${t.ref})`, branch: `${other.ref.toLowerCase()}-changelog` }));
    // GitHub hears only that it arrived, never which tasks matched.
    expect(opened.json).toEqual({ ok: true });

    const d = await g.detail(t.ref);
    expect(d.github).toEqual([expect.objectContaining({ kind: 'pull', repo: REPO, number: 7, title: `Fix login (${t.ref})`, state: 'open', url: `https://github.com/${REPO}/pull/7` })]);
    expect(d.github[0].linkedBy).toMatchObject({ name: 'GitHub', kind: 'system', app: 'github' });
    expect((await g.detail(other.ref)).github).toHaveLength(1);
    const linked = (await g.activity(t.ref)).find((i) => i.type === 'github');
    expect(linked.payload).toMatchObject({ action: 'linked', number: 7, state: 'open', by: 'octocat' });

    // Edits change nothing that is news; the same delivery twice links nothing twice.
    expect((await g.deliver('pull_request', pr(7, { action: 'edited', title: `Fix login (${t.ref})`, branch: `${other.ref.toLowerCase()}-changelog` }))).json).toEqual({ ok: true });

    const merged = await g.deliver('pull_request', pr(7, { action: 'closed', state: 'closed', merged: true, title: `Fix login (${t.ref})` }));
    expect(merged.json).toEqual({ ok: true });
    const done = await g.detail(t.ref);
    expect(done.status).toBe('done');
    expect(done.github[0].state).toBe('merged');
    const items = await g.activity(t.ref);
    expect(items.find((i) => i.type === 'github' && i.payload.action === 'merged')).toBeTruthy();
    expect(items.find((i) => i.type === 'task_updated')).toMatchObject({ actor: { name: 'GitHub' }, payload: { status: { to: 'done' } } });
    // The person who made it hears that it's finished, from GitHub.
    const inbox = await ok(`/api/w/${g.ws}/inbox`, { token: g.owner });
    expect(inbox.find((e: any) => e.reason === 'completed' && e.task?.id === t.id)).toMatchObject({ from: { name: 'GitHub' } });
  });

  it('keeps a task open while another pull request is open or a person has a criterion to check', async () => {
    const g = await connected();
    const two = await g.task('Two pull requests');
    const review = await g.task('Needs a review');
    await ok(`/api/w/${g.ws}/tasks/${review.id}/criteria`, { token: g.owner, body: { text: 'Design looks right', ownerActorId: g.ownerActorId } });
    await g.deliver('pull_request', pr(1, { title: `${two.ref} part 1` }));
    await g.deliver('pull_request', pr(2, { title: `${two.ref} part 2`, draft: true }));
    await g.deliver('pull_request', pr(3, { title: `${review.ref}` }));

    await g.deliver('pull_request', pr(1, { action: 'closed', state: 'closed', merged: true, title: `${two.ref} part 1` }));
    await g.deliver('pull_request', pr(3, { action: 'closed', state: 'closed', merged: true, title: `${review.ref}` }));
    expect((await g.detail(two.ref)).status).toBe('todo');
    expect((await g.detail(review.ref)).status).toBe('todo');

    await g.deliver('pull_request', pr(2, { action: 'closed', state: 'closed', merged: true, title: `${two.ref} part 2` }));
    expect((await g.detail(two.ref)).status).toBe('done');
  });

  it('leaves tasks open on merge when that is turned off', async () => {
    const g = await connected({ closeOnMerge: false });
    const t = await g.task('Stays open');
    await g.deliver('pull_request', pr(4, { title: t.ref }));
    await g.deliver('pull_request', pr(4, { action: 'closed', state: 'closed', merged: true, title: t.ref }));
    const d = await g.detail(t.ref);
    expect(d.status).toBe('todo');
    expect(d.github[0].state).toBe('merged');
  });

  it('keeps linked issues current, and drops ones that are deleted', async () => {
    const g = await connected();
    const t = await g.task('Triage the bug');
    const issue = (action: string, state = 'open') => ({
      action, issue: { number: 12, title: `Crash on save (${t.ref})`, body: null, state }, repository: { full_name: REPO }, sender: { login: 'hubot' },
    });
    expect((await g.deliver('issues', issue('opened'))).json).toEqual({ ok: true });
    await g.deliver('issues', issue('closed', 'closed'));
    const d = await g.detail(t.ref);
    expect(d.github[0]).toMatchObject({ kind: 'issue', state: 'closed', url: `https://github.com/${REPO}/issues/12` });
    expect(d.status).toBe('todo');
    await g.deliver('issues', issue('deleted', 'closed'));
    expect((await g.detail(t.ref)).github).toEqual([]);
  });
});

describe('GitHub links in text', () => {
  it('links pull requests and issues pasted in a brief or comment, and reads them from GitHub', async () => {
    const { ws, owner } = await bootstrap();
    const hits = githubApi({
      '/repos/Acme/site/pulls/42': { title: 'Add dark mode', state: 'closed', draft: false, merged: true, html_url: 'https://github.com/Acme/site/pull/42' },
      '/repos/acme/docs/issues/9': { title: 'Typo in setup guide', state: 'open', html_url: 'https://github.com/Acme/docs/issues/9' },
    });
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Dark mode', description: 'Started in https://github.com/Acme/site/pull/42/files' } });
    await ok(`/api/w/${ws}/tasks/${t.id}/comments`, { token: owner, body: { body: 'Also [this](https://github.com/acme/docs/issues/9#issuecomment-1), and https://github.com/Acme/site/pull/42 again.' } });
    await settle();
    const d = await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner });
    expect(d.github).toEqual([
      expect.objectContaining({ repo: 'Acme/site', number: 42, kind: 'pull', title: 'Add dark mode', state: 'merged' }),
      expect.objectContaining({ repo: 'Acme/docs', number: 9, kind: 'issue', title: 'Typo in setup guide', state: 'open' }),
    ]);
    // Without a connection, GitHub is read without a token; a synced link is not news in the thread.
    expect(hits.every((h) => h.auth === null)).toBe(true);
    expect(d.status).toBe('todo');

    await ok(`/api/w/${ws}/tasks/${t.id}/github/${d.github[1].id}`, { method: 'DELETE', token: owner });
    const after = await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner });
    expect(after.github.map((l: any) => l.number)).toEqual([42]);
    const items = (await ok(`/api/w/${ws}/tasks/${t.ref}/activity`, { token: owner })).items as any[];
    expect(items.filter((i) => i.type === 'github').map((i) => i.payload.action)).toEqual(['synced', 'synced', 'unlinked']);
  });

  it('reads a private repository with the token only once its webhook reports here, and keeps a link GitHub cannot read', async () => {
    const hits = githubApi({
      '/repos/Acme/site/pulls/3': { title: 'Secret work', state: 'open', draft: true, html_url: 'https://github.com/Acme/site/pull/3' },
      '/repos/Acme/other/pulls/5': { title: 'Elsewhere', state: 'open', draft: false, html_url: 'https://github.com/Acme/other/pull/5' },
    });
    const g = await connected({ token: 'ghp_valid' });
    // Acme/site's webhook links a task here, which makes it one of this workspace's repositories.
    const named = await g.task('Named by a pull request');
    await g.deliver('pull_request', pr(1, { title: `Work (${named.ref})` }));
    const t = await g.task('Private', { description: 'https://github.com/Acme/site/pull/3, https://github.com/Acme/other/pull/5 and https://github.com/Acme/gone/pull/1' });
    await settle();
    expect((await g.detail(t.ref)).github).toEqual([
      expect.objectContaining({ repo: 'Acme/site', number: 3, title: 'Secret work', state: 'draft' }),
      expect.objectContaining({ repo: 'Acme/other', number: 5 }),
      expect.objectContaining({ repo: 'Acme/gone', number: 1, title: null, state: 'unknown' }),
    ]);
    // Anyone can paste a link: the token goes only to repositories connected here.
    const auth = (repo: string) => hits.filter((h) => h.url.includes(`/repos/${repo}/`)).map((h) => h.auth);
    expect(auth('Acme/site')).toEqual(['Bearer ghp_valid']);
    expect(auth('Acme/other')).toEqual([null]);
    expect(auth('Acme/gone')).toEqual([null]);
  });

  it('accepts a delivery once, counts unsigned posts, and leaves private-project tasks to their people', async () => {
    const g = await connected();
    const open = await g.task('Open work');
    const project = await ok(`/api/w/${g.ws}/projects`, { token: g.owner, body: { name: 'Stealth', private: true } });
    const hidden = await g.task('Hidden work', { projectId: project.id });
    const body = JSON.stringify(pr(8, { title: `Touches ${open.ref} and ${hidden.ref}` }));
    const signed = { 'Content-Type': 'application/json', 'X-GitHub-Event': 'pull_request', 'X-GitHub-Delivery': 'd-1', 'X-Hub-Signature-256': await hexHmac(g.settings.secret, body) };
    expect((await call(g.path, { raw: body, headers: signed })).json).toEqual({ ok: true });
    // A reference names only tasks everyone in the workspace can see.
    expect((await g.detail(open.ref)).github).toHaveLength(1);
    expect((await g.detail(hidden.ref)).github).toHaveLength(0);
    // The same delivery again (a replay, or GitHub's redeliver) changes nothing.
    expect((await call(g.path, { raw: body, headers: signed })).json).toEqual({ ok: true, ignored: 'duplicate' });
    // Unsigned posts are refused, and after a while counted against the sender.
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call(g.path, { raw: '{}', headers: { 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': 'sha256=00', 'CF-Connecting-IP': '203.0.113.9' } })).status;
    expect(last).toBe(429);
  });

  it('keeps the name webhooks match on when GitHub answers for a moved repository', async () => {
    const { ws, owner } = await bootstrap();
    githubApi({ '/repos/old-org/site/pulls/4': { title: 'Moved', state: 'open', draft: false, merged: false, html_url: 'https://github.com/new-org/site/pull/4' } });
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Moved repo', description: 'https://github.com/old-org/site/pull/4' } });
    await settle();
    expect((await ok(`/api/w/${ws}/tasks/${t.ref}`, { token: owner })).github).toEqual([expect.objectContaining({ repo: 'old-org/site', title: 'Moved', state: 'open' })]);
  });

  it('shows agents the links in get_task, and links the ones they post', async () => {
    const { ws, owner } = await bootstrap();
    githubApi({ '/repos/Acme/site/pulls/5': { title: 'Agent PR', state: 'open', draft: false, merged: false, html_url: 'https://github.com/Acme/site/pull/5' } });
    const agent = await connectAgent(ws, owner, 'Claude');
    const t = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'For the agent', assigneeIds: [agent.actorId] } });
    const { client, mustTool } = await mcpClient(ws, agent.token);
    try {
      await mustTool('request_review', { taskId: t.ref, message: 'Ready for review: https://github.com/Acme/site/pull/5' });
      await settle();
      const got = await mustTool('get_task', { taskId: t.ref });
      expect(got.github).toEqual([expect.objectContaining({ number: 5, title: 'Agent PR', state: 'open', linkedBy: expect.objectContaining({ id: agent.actorId }) })]);
    } finally {
      await client.close();
    }
  });
});
