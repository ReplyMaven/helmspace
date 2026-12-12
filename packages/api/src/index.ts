import { Hono, type Context } from 'hono';
import { ZodError } from 'zod';
import {
  agents, auth, avatars, comments, Core, HelmspaceError, files, github, inbox, labels, people, projects, runners, schedules, shares, tasks, type Principal,
} from '@helmspace/core';
import { parseJsonObject } from './json';
import { oauthRoutes } from './oauth/routes';
import { clearSession, clientIp, endSession, principalForUser, requireUser, sameOrigin, setSession, startSession } from './session';

export { authenticateSocket, clientIp, type CoreEnv } from './session';

type ApiEnv = { Variables: { core: Core; principal: Principal } };

export function errorResponse(err: unknown, c: Context): Response {
  if (err instanceof HelmspaceError) {
    // `table` names a database index: it guides retries inside Helmspace and is not for clients.
    const { table: _table, ...details } = err.details ?? {};
    return c.json({ error: { code: err.code, message: err.message, ...(Object.keys(details).length ? { details } : {}) } }, err.status as 400);
  }
  if (err instanceof ZodError) {
    return c.json({ error: { code: 'invalid', message: 'Invalid input', details: { issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } } }, 400);
  }
  console.error(err);
  return c.json({ error: { code: 'internal', message: 'Something went wrong' } }, 500);
}

/** JSON request bodies must say so. A cross-site form cannot send application/json without a CORS preflight. */
async function body<T = Record<string, unknown>>(c: Context): Promise<T> {
  const text = await c.req.text();
  if (text && !(c.req.header('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new HelmspaceError('invalid', 'Send the body as application/json');
  }
  return parseJsonObject(text) as T;
}

const bodyWith = async <T,>(c: Context, extra: Record<string, string>) => ({ ...(await body(c)), ...extra }) as T;
const ok = (c: Context) => c.json({ ok: true });

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Cookie-authenticated routes that change state. The OAuth token, registration and revocation endpoints are cross-origin by design and use no cookies. */
const COOKIE_ROUTES = /^\/(api\/|oauth\/(authorize|runner$|signin\/|signout))/;

/**
 * The HTTP API. `getCore` builds the core for each request (ports come from the runtime).
 * Mounted at the root: /api, the OAuth server (/oauth, /.well-known) and the signed /uploads and /files URLs.
 */
export function createApi(getCore: (c: Context) => Core) {
  const app = new Hono<ApiEnv>();
  app.onError(errorResponse);
  app.use('*', async (c, next) => {
    c.set('core', getCore(c));
    await next();
  });
  // Blocks cross-site requests (CSRF and login CSRF) on every cookie route, before any handler runs.
  app.use('*', async (c, next) => {
    if (UNSAFE.has(c.req.method) && COOKIE_ROUTES.test(c.req.path) && !sameOrigin(c, c.var.core.ports.config.publicUrl)) {
      return c.json({ error: { code: 'forbidden', message: 'Cross-site request blocked' } }, 403);
    }
    await next();
  });
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    // Responses are JSON; a browser must never sniff one into something it would render or run.
    c.header('X-Content-Type-Options', 'nosniff');
  });

  app.route('/', oauthRoutes());

  // ---------------------------------------------------------------- auth and setup
  app.get('/api/setup', async (c) => c.json({ needed: await auth.setupNeeded(c.var.core) }));
  // What the web app shows a signed-out visitor at `/`: the landing page (helmspace.sh) or sign-in (everyone else).
  app.get('/api/site', (c) => {
    const { landingPage, publicUrl } = c.var.core.ports.config;
    // publicUrl: the site's own address, for canonical links that never name another host it is reached by.
    return c.json({ landing: landingPage === true, publicUrl });
  });
  app.post('/api/setup', async (c) => {
    const res = await auth.setup(c.var.core, await body(c), { ip: clientIp(c) });
    setSession(c, c.var.core.ports.config.publicUrl, res.sessionToken);
    return c.json({ workspaceId: res.workspaceId, slug: res.slug });
  });
  app.post('/api/auth/code', async (c) => {
    const b = await body<{ email?: string }>(c);
    await auth.requestLoginCode(c.var.core, b.email ?? '', { ip: clientIp(c) });
    return ok(c);
  });
  app.post('/api/auth/verify', async (c) => {
    const b = await body<{ email?: string; code?: string; name?: string }>(c);
    await startSession(c, c.var.core, { email: b.email ?? '', code: b.code ?? '', name: b.name });
    return ok(c);
  });
  app.post('/api/auth/signout', async (c) => {
    await endSession(c, c.var.core);
    return ok(c);
  });
  app.post('/api/auth/signout-everywhere', async (c) => {
    const { user } = await requireUser(c);
    await auth.signOutEverywhere(c.var.core, user.id);
    clearSession(c, c.var.core.ports.config.publicUrl);
    return ok(c);
  });
  app.get('/api/me', async (c) => {
    const { user } = await requireUser(c);
    const [workspaces, requests] = await Promise.all([people.myWorkspaces(c.var.core, user.id), people.myAccessRequests(c.var.core, user.id)]);
    return c.json({ user: { id: user.id, email: user.email, name: user.name, avatarUrl: avatars.avatarUrl(c.var.core.ports.config.filesUrl, user.avatarKey), notificationsOff: user.notificationsOff }, workspaces, requests });
  });
  app.patch('/api/me', async (c) => {
    const { user } = await requireUser(c);
    await people.updateProfile(c.var.core, user.id, await body(c));
    return ok(c);
  });
  /** Anyone signed in can start a workspace; they own it. */
  app.post('/api/workspaces', async (c) => {
    const { user } = await requireUser(c);
    return c.json(await auth.createWorkspace(c.var.core, user, await body(c)), 201);
  });
  /** Profile photos: the raw image is the body (PNG, JPEG or WebP). */
  app.put('/api/me/avatar', async (c) => {
    const { user } = await requireUser(c);
    const len = c.req.header('Content-Length');
    return c.json(await avatars.setAvatar(c.var.core, user.id, c.req.raw.body, c.req.header('Content-Type'), len ? Number(len) : null));
  });
  app.delete('/api/me/avatar', async (c) => {
    const { user } = await requireUser(c);
    await avatars.removeAvatar(c.var.core, user.id);
    return ok(c);
  });

  // ---------------------------------------------------------------- signed file URLs (no session; the signature is the credential)
  app.put('/uploads/:id', async (c) => {
    const len = c.req.header('Content-Length');
    await files.receiveUpload(c.var.core, c.req.param('id'), c.req.query('exp') ?? null, c.req.query('sig') ?? null, c.req.raw.body, len ? Number(len) : null);
    return c.json({ ok: true, next: 'Call finalize_upload with this attachmentId.' });
  });
  // Public by unguessable key (no session), like a signed file URL.
  app.get('/avatars/*', (c) => avatars.serveAvatar(c.var.core, c.req.path.slice(1)));
  /** GitHub's webhook for a workspace (Settings › GitHub). No session: the payload's signature is the credential. */
  app.post('/api/github/:workspaceId', async (c) => c.json(await github.receive(c.var.core, c.req.param('workspaceId'), {
    event: c.req.header('X-GitHub-Event') ?? null,
    signature: c.req.header('X-Hub-Signature-256') ?? null,
    id: c.req.header('X-GitHub-Delivery') ?? null,
    ip: clientIp(c),
    body: new Uint8Array(await c.req.arrayBuffer()),
  })));
  /** A shared task, or one of its sub-tasks, for anyone with the link. No session: the link's secret is the credential. */
  const shared = async (c: Context, ref: string | null) => {
    c.header('X-Robots-Tag', 'noindex, nofollow');
    return c.json(await shares.view(c.var.core, c.req.param('token')!, ref, { ip: clientIp(c) }));
  };
  app.get('/api/share/:token', (c) => shared(c, null));
  app.get('/api/share/:token/:ref', (c) => shared(c, c.req.param('ref')));
  app.get('/files/:id', (c) => files.serveFile(c.var.core, c.req.param('id'), c.req.query('exp') ?? null, c.req.query('sig') ?? null, c.req.header('Range') ?? null, c.req.query('download') === '1', c.req.header('Sec-Fetch-Dest') ?? null));

  // ---------------------------------------------------------------- workspace routes
  const w = new Hono<ApiEnv>();
  w.use('*', async (c, next) => {
    const { user } = await requireUser(c);
    c.set('principal', await principalForUser(c.var.core, user, c.req.param('ws')!));
    await next();
  });
  const P = (c: Context<ApiEnv>) => [c.var.core, c.var.principal] as const;

  w.get('/', async (c) => c.json(await people.workspaceInfo(...P(c))));
  w.patch('/settings', async (c) => c.json(await people.updateSettings(...P(c), await body(c))));
  /** The workspace's logo: the raw image is the body (PNG, JPEG or WebP). Admins only. */
  w.put('/logo', async (c) => {
    const len = c.req.header('Content-Length');
    return c.json(await avatars.setWorkspaceLogo(...P(c), c.req.raw.body, c.req.header('Content-Type'), len ? Number(len) : null));
  });
  w.delete('/logo', async (c) => { await avatars.removeWorkspaceLogo(...P(c)); return ok(c); });
  w.get('/actors', async (c) => c.json(await people.listActors(...P(c))));
  w.get('/members', async (c) => c.json(await people.listMembers(...P(c))));
  w.post('/invites', async (c) => { await people.invite(...P(c), await body(c)); return ok(c); });
  w.get('/invites', async (c) => c.json(await people.listInvites(...P(c))));
  w.delete('/invites/:id', async (c) => { await people.revokeInvite(...P(c), c.req.param('id')); return ok(c); });
  w.get('/access-requests', async (c) => c.json(await people.listAccessRequests(...P(c))));
  w.post('/access-requests/:id', async (c) => { await people.decideAccessRequest(...P(c), c.req.param('id'), await body(c)); return ok(c); });
  w.get('/counts', async (c) => c.json(await inbox.counts(...P(c))));
  w.delete('/members/:userId', async (c) => { await people.removeMember(...P(c), c.req.param('userId')); return ok(c); });
  w.patch('/members/:userId', async (c) => { await people.setRole(...P(c), c.req.param('userId'), (await body<{ role: 'owner' | 'admin' | 'member' }>(c)).role); return ok(c); });
  w.get('/projects', async (c) => c.json(await projects.listProjects(...P(c))));
  w.post('/projects', async (c) => c.json(await projects.createProject(...P(c), await body(c)), 201));
  w.get('/projects/:id', async (c) => c.json(await projects.getProject(...P(c), c.req.param('id'))));
  w.patch('/projects/:id', async (c) => { await projects.updateProject(...P(c), c.req.param('id'), await body(c)); return ok(c); });
  w.post('/projects/:id/members', async (c) => { await projects.addProjectMembers(...P(c), c.req.param('id'), await body(c)); return ok(c); });
  w.delete('/projects/:id/members/:actorId', async (c) => { await projects.removeProjectMember(...P(c), c.req.param('id'), c.req.param('actorId')); return ok(c); });
  w.get('/labels', async (c) => c.json(await labels.listLabels(...P(c), { includeArchived: c.req.query('archived') === 'true' })));
  w.post('/labels', async (c) => c.json(await labels.createLabel(...P(c), await body(c)), 201));
  w.patch('/labels/:id', async (c) => { await labels.updateLabel(...P(c), c.req.param('id'), await body(c)); return ok(c); });
  w.delete('/labels/:id', async (c) => { await labels.deleteLabel(...P(c), c.req.param('id')); return ok(c); });

  w.get('/tasks', async (c) => {
    const q = c.req.query();
    return c.json(await tasks.listTasks(...P(c), {
      ...(q.status ? { status: q.status === 'open' || q.status === 'all' ? q.status : q.status.split(',') } : {}),
      ...(q.assignee ? { assignee: q.assignee } : {}),
      ...(q.project ? { projectId: q.project } : {}),
      ...(q.label ? { label: q.label } : {}),
      ...(q.parent ? { parentTaskId: q.parent } : {}),
      ...(q.archived ? { includeArchived: q.archived === 'true' } : {}),
      ...(q.limit ? { limit: Number(q.limit) } : {}),
      ...(q.cursor ? { cursor: q.cursor } : {}),
    }));
  });
  w.post('/tasks', async (c) => c.json(await tasks.createTask(...P(c), await body(c)), 201));
  w.get('/tasks/:id', async (c) => c.json(await tasks.getTask(...P(c), c.req.param('id'))));
  w.patch('/tasks/:id', async (c) => c.json(await tasks.updateTask(...P(c), await bodyWith(c, { taskId: c.req.param('id') }))));
  w.delete('/tasks/:id', async (c) => { await tasks.deleteTask(...P(c), c.req.param('id')); return ok(c); });
  w.post('/tasks/:id/assign', async (c) => c.json(await tasks.assign(...P(c), await bodyWith(c, { taskId: c.req.param('id') }))));
  w.post('/tasks/:id/unassign', async (c) => c.json(await tasks.unassign(...P(c), await bodyWith(c, { taskId: c.req.param('id') }))));
  w.post('/tasks/:id/criteria', async (c) => c.json(await tasks.setCriterion(...P(c), await bodyWith(c, { taskId: c.req.param('id') }))));
  w.post('/tasks/:id/questions/:question', async (c) => { await runners.answerQuestion(...P(c), c.req.param('id'), c.req.param('question'), await body(c)); return ok(c); });
  w.post('/tasks/:id/archive', async (c) => c.json(await tasks.archiveTask(...P(c), await bodyWith(c, { taskId: c.req.param('id') }))));
  w.get('/tasks/:id/activity', async (c) => {
    const before = c.req.query('before');
    const limit = c.req.query('limit');
    return c.json(await comments.listActivity(...P(c), { taskId: c.req.param('id'), ...(before ? { before: Number(before) } : {}), ...(limit ? { limit: Number(limit) } : {}) }));
  });
  w.post('/tasks/:id/comments', async (c) => c.json(await comments.addComment(...P(c), await bodyWith(c, { taskId: c.req.param('id') })), 201));
  /** Opens a task in a private project to the whole workspace, or closes it again: { openToWorkspace }. Project members only. */
  w.put('/tasks/:id/access', async (c) => { await shares.setOpen(...P(c), c.req.param('id'), (await body<{ openToWorkspace?: unknown }>(c)).openToWorkspace === true); return ok(c); });
  w.post('/tasks/:id/share', async (c) => c.json(await shares.share(...P(c), c.req.param('id'))));
  w.delete('/tasks/:id/share', async (c) => { await shares.unshare(...P(c), c.req.param('id')); return ok(c); });
  w.delete('/tasks/:id/github/:linkId', async (c) => { await github.unlink(...P(c), c.req.param('id'), c.req.param('linkId')); return ok(c); });
  w.patch('/comments/:id', async (c) => { await comments.editComment(...P(c), await bodyWith(c, { commentId: c.req.param('id') })); return ok(c); });
  w.delete('/comments/:id', async (c) => { await comments.deleteComment(...P(c), { commentId: c.req.param('id') }); return ok(c); });

  /** App uploads: ask for a signed link, PUT the file to it, then finalize. */
  w.post('/uploads', async (c) => c.json(await files.requestUpload(...P(c), await body(c)), 201));
  w.post('/uploads/:id/finalize', async (c) => c.json(await files.finalizeUpload(...P(c), await bodyWith(c, { attachmentId: c.req.param('id') }))));

  w.get('/search', async (c) => c.json(await tasks.searchTasks(...P(c), { query: c.req.query('q') ?? '', ...(c.req.query('limit') ? { limit: Number(c.req.query('limit')) } : {}) })));
  w.get('/inbox', async (c) => c.json(await inbox.listInbox(...P(c), { unreadOnly: c.req.query('unread') === 'true' })));
  w.post('/inbox/read', async (c) => c.json(await inbox.markRead(...P(c), await body(c))));

  w.get('/schedules', async (c) => c.json(await schedules.listSchedules(...P(c))));
  w.post('/schedules', async (c) => c.json(await schedules.createSchedule(...P(c), await body(c)), 201));
  w.patch('/schedules/:id', async (c) => c.json(await schedules.updateSchedule(...P(c), await bodyWith(c, { scheduleId: c.req.param('id') }))));
  w.delete('/schedules/:id', async (c) => { await schedules.deleteSchedule(...P(c), { scheduleId: c.req.param('id') }); return ok(c); });
  w.post('/schedules/:id/run', async (c) => c.json(await schedules.runScheduleNow(...P(c), { scheduleId: c.req.param('id') }), 201));

  w.get('/agents', async (c) => c.json(await agents.listAgents(...P(c))));
  w.patch('/agents/:id', async (c) => { await agents.renameAgent(...P(c), c.req.param('id'), (await body<{ name: string }>(c)).name); return ok(c); });
  w.delete('/agents/:id', async (c) => { await agents.revokeAgent(...P(c), c.req.param('id')); return ok(c); });
  /** Another agent on the same app sign-in (a Grok Bot sub-agent, a Claude routine). */
  w.post('/agents/:id/agents', async (c) => c.json(await agents.addAgent(...P(c), c.req.param('id'), (await body<{ name: string }>(c)).name ?? ''), 201));
  w.put('/agents/:id/wakeup', async (c) => c.json(await agents.setAgentWakeup(...P(c), c.req.param('id'), await body(c))));
  w.delete('/agents/:id/wakeup', async (c) => { await agents.removeAgentWakeup(...P(c), c.req.param('id')); return ok(c); });
  w.patch('/agents/:id/runner', async (c) => { await agents.setAgentRunnerAccess(...P(c), c.req.param('id'), await body(c)); return ok(c); });
  w.delete('/agents/:id/runner', async (c) => { await agents.removeAgentRunner(...P(c), c.req.param('id')); return ok(c); });

  w.get('/github', async (c) => c.json(await github.getSettings(...P(c))));
  /** Connects GitHub, or changes the connection: { closeOnMerge?, token? } (token null removes it). Admins only. */
  w.put('/github', async (c) => c.json(await github.saveSettings(...P(c), await body(c))));
  w.post('/github/rotate', async (c) => c.json(await github.rotateSecret(...P(c))));
  w.delete('/github', async (c) => { await github.disconnect(...P(c)); return ok(c); });

  app.route('/api/w/:ws', w);
  return app;
}
