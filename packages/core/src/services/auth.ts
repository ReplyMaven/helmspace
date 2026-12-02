import { sql, type CompiledQuery } from 'kysely';
import { z } from 'zod';
import { DEFAULT_SETTINGS, parseSettings, type Core, type WorkspaceSettings } from '../core';
import { HelmspaceError, forbidden } from '../errors';
import { workspaceKey } from '../schemas';
import { hmac, ipBucket, parseJson, randomDigits, randomToken, sha256, timingSafeEqual, uuid7 } from '../util';
import { accessRequestMail, domainOf, email, isPublicMailDomain, signInCodeMail } from './mail';
import { joinWorkspace } from './people';
import { createStarterTasks } from './starter';
import { mailWorkspace } from './mail-data';

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const CODE_TTL = 10 * 60 * 1000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Guesses allowed per code. Each attempt is reserved atomically before the code is compared. */
const CODE_ATTEMPTS = 5;
/**
 * Guesses at one address's codes per day. Counted per sending address first, so one stranger cannot lock someone out
 * by guessing wrong on purpose, then in total: with 6-digit codes a targeted guess stays below 1 in 20,000 a day.
 */
const EMAIL_ATTEMPTS_PER_DAY_PER_IP = 10;
const EMAIL_ATTEMPTS_PER_DAY = 50;

/** Where a request came from, for rate limits. */
export interface RequestMeta {
  ip?: string | null;
}
const ipOf = (meta: RequestMeta) => ipBucket(meta.ip);

/** One message for every failed verification, so it never reveals whether an email has an account. */
const badCode = () => new HelmspaceError('unauthorized', 'That code is wrong or has expired. Request a new one.');

/** Keyed with the signing secret: a 6-digit code has only a million values, so a plain hash in a leaked table is no protection. */
const loginCodeHash = (core: Core, addr: string, code: string) => hmac(core.ports.config.signingSecret, `login-code\n${addr}:${code}`);

const setupInput = z.object({
  setupCode: z.string().min(1),
  workspaceName: z.string().trim().min(1).max(100),
  key: workspaceKey.default('TASK'),
  email,
  name: z.string().trim().min(1).max(100),
  /** Let others at the owner's email domain ask to join. Ignored for public email domains. */
  allowDomainRequests: z.boolean().default(false),
  /** Start the owner off with a few tasks (connect an agent, invite teammates…). The web app asks for them. */
  starterTasks: z.boolean().default(false),
});

/** Creates a session. The token goes only into an HttpOnly cookie; it is never returned in a response body. */
async function createSession(core: Core, userId: string): Promise<string> {
  const token = randomToken();
  const now = core.now();
  await core.db.batch([
    core.k.insertInto('sessions').values({ id: uuid7(now), user_id: userId, token_hash: await sha256(token), created_at: now, expires_at: now + SESSION_TTL }).compile(),
  ]);
  return `ses_${token}`;
}

/** Hash used to find a session's realtime connections. */
export const sessionHash = (token: string) => sha256(`session\n${token}`);

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace';
}

/** Whether this server still needs its first-run setup (no workspace yet). */
export async function setupNeeded(core: Core): Promise<boolean> {
  return !(await core.k.selectFrom('workspaces').select('id').limit(1).executeTakeFirst());
}

/**
 * The rows of a new workspace: the workspace, its counters, the owner as a member, and the system actor that schedules
 * act as. `guard` goes first when given (first-run setup refuses a second workspace).
 */
async function workspaceRows(core: Core, w: { id: string; name: string; slug: string; settings: WorkspaceSettings; owner: { id: string; name: string }; now: number }) {
  const k = core.k;
  return [
    k.insertInto('workspaces').values({ id: w.id, name: w.name, slug: w.slug, settings: JSON.stringify(w.settings), created_at: w.now }).compile(),
    k.insertInto('workspace_counters').values({ workspace_id: w.id, next_task_number: 0, next_event_cursor: 0 }).compile(),
    ...(await joinWorkspace(core, w.id, w.owner, 'owner', w.now)),
    k.insertInto('actors').values({ id: uuid7(w.now), workspace_id: w.id, kind: 'system', user_id: null, agent_id: null, display_name: 'Schedule', created_at: w.now }).compile(),
  ];
}

async function addStarterTasks(core: Core, workspaceId: string, userId: string) {
  const owner = await core.k.selectFrom('actors').select('id').where('workspace_id', '=', workspaceId).where('user_id', '=', userId).executeTakeFirstOrThrow();
  await createStarterTasks(core, workspaceId, owner.id);
}

/** First run: the person holding the setup code creates the workspace and becomes its owner. */
export async function setup(core: Core, raw: z.input<typeof setupInput>, meta: RequestMeta = {}): Promise<{ sessionToken: string; workspaceId: string; slug: string }> {
  await core.rateLimit(`setup:${ipOf(meta)}`, 10, HOUR);
  const input = setupInput.parse(raw);
  const expected = core.ports.config.setupCode;
  // The code is checked first, so its length is never a hint to someone without it.
  if (!expected || !timingSafeEqual(await sha256(expected), await sha256(input.setupCode))) throw new HelmspaceError('unauthorized', 'Wrong setup code');
  if (expected.length < 16 && core.ports.config.publicUrl.startsWith('https://')) {
    throw forbidden('SETUP_CODE must be at least 16 characters on a public server. Set a longer one and try again.');
  }
  const any = await core.k.selectFrom('workspaces').select('id').limit(1).executeTakeFirst();
  if (any) throw forbidden('Helmspace is already set up. Sign in instead.');
  const now = core.now();
  const workspaceId = uuid7(now);
  const slug = slugify(input.workspaceName);
  const existingUser = await core.k.selectFrom('users').select('id').where('email', '=', input.email).executeTakeFirst();
  const userId = existingUser?.id ?? uuid7(now);
  const ownDomain = domainOf(input.email);
  const settings: WorkspaceSettings = { ...DEFAULT_SETTINGS, key: input.key, accessDomains: input.allowDomainRequests && !isPublicMailDomain(ownDomain) ? [ownDomain] : [] };
  const k = core.k;
  await core.db.batch([
    // Two setups racing: only the first creates a workspace.
    sql`INSERT INTO _guard (ok) SELECT 0 WHERE EXISTS (SELECT 1 FROM workspaces)`.compile(k),
    ...(existingUser ? [] : [k.insertInto('users').values({ id: userId, email: input.email, name: input.name, avatar_key: null, created_at: now }).compile()]),
    ...(await workspaceRows(core, { id: workspaceId, name: input.workspaceName, slug, settings, owner: { id: userId, name: input.name }, now })),
  ]).catch((e) => {
    if (core.db.classifyError(e).kind === 'guard') throw forbidden('Helmspace is already set up. Sign in instead.');
    throw e;
  });
  if (input.starterTasks) await addStarterTasks(core, workspaceId, userId);
  return { sessionToken: await createSession(core, userId), workspaceId, slug };
}

export const createWorkspaceInput = z.object({
  name: z.string().trim().min(1, 'Name the workspace').max(100),
  key: workspaceKey,
  /** A few tasks to start from (connect an agent, invite teammates…). */
  starterTasks: z.boolean().default(true),
});

/** A free web address for a workspace name: "acme", else "acme-2", "acme-3"… */
async function freeSlug(core: Core, name: string): Promise<string> {
  const base = slugify(name);
  const taken = new Set((await core.k.selectFrom('workspaces').select('slug')
    .where((eb) => eb.or([eb('slug', '=', base), eb('slug', 'like', `${base}-%`)])).execute()).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * Anyone signed in can start a workspace and owns it. Joining someone else's stays by invite or by email domain.
 * A name another workspace already uses gets the next free web address.
 */
export async function createWorkspace(core: Core, user: { id: string; name: string }, raw: z.input<typeof createWorkspaceInput>): Promise<{ workspaceId: string; slug: string }> {
  const input = createWorkspaceInput.parse(raw);
  await core.rateLimit(`create-workspace:${user.id}`, 10, DAY, 'You’ve started several workspaces today. Try again tomorrow.');
  const now = core.now();
  const workspaceId = uuid7(now);
  const settings: WorkspaceSettings = { ...DEFAULT_SETTINGS, key: input.key, accessDomains: [] };
  for (let attempt = 0; ; attempt++) {
    const slug = attempt === 0 ? await freeSlug(core, input.name) : `${slugify(input.name)}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    try {
      await core.db.batch(await workspaceRows(core, { id: workspaceId, name: input.name, slug, settings, owner: user, now }));
      if (input.starterTasks) await addStarterTasks(core, workspaceId, user.id);
      return { workspaceId, slug };
    } catch (e) {
      // Someone took the same address a moment ago: once more with a random ending.
      if (attempt === 0 && core.db.classifyError(e).kind === 'unique') continue;
      throw e;
    }
  }
}

/**
 * Sends a sign-in code. Looks the same from outside whether or not the email can sign in: the same
 * limits apply to every address, and the email is sent after the response so timing does not tell.
 */
export async function requestLoginCode(core: Core, rawEmail: unknown, meta: RequestMeta = {}): Promise<void> {
  const addr = email.parse(rawEmail);
  const tooMany = 'Too many codes requested. Try again later.';
  await core.rateLimit(`code-ip:${ipOf(meta)}`, 60, HOUR, tooMany);
  // Per address, and per address from one sender: a stranger asking for someone's codes cannot use up their own requests.
  await core.rateLimit(`code-email-ip:${addr}:${ipOf(meta)}`, 5, HOUR, tooMany);
  await core.rateLimit(`code-email:${addr}`, 20, HOUR, tooMany);
  const now = core.now();
  // The same reads and the same write for every address, so response time does not tell who has an account.
  const [user, invite, workspaces] = await Promise.all([
    core.k.selectFrom('users').select('id').where('email', '=', addr).executeTakeFirst(),
    core.k.selectFrom('invites').select('id').where('email', '=', addr).where('accepted_at', 'is', null).executeTakeFirst(),
    core.k.selectFrom('workspaces').select('settings').execute(),
  ]);
  const domain = domainOf(addr);
  const canJoin = !!(user || invite || workspaces.map((w) => parseSettings(w.settings)).some((s) => s.openSignups || s.accessDomains.includes(domain)));
  const code = randomDigits(6);
  // Addresses that cannot sign in get a code row too (never emailed), so verification also does the same work.
  await core.db.batch([
    core.k.insertInto('login_codes').values({ id: uuid7(now), email: addr, code_hash: await loginCodeHash(core, addr, canJoin ? code : randomToken()), created_at: now, expires_at: now + CODE_TTL, used_at: null, attempts: 0 }).compile(),
  ]);
  if (!canJoin) return;
  core.defer(core.ports.mailer.send(signInCodeMail(core.ports.config.publicUrl, addr, code)));
}

/** A readable default name from an email address: "dana.lee+work@x.com" → "Dana Lee". People can change it later. */
function nameFromEmail(addr: string): string {
  const local = addr.split('@')[0]!;
  const words = local.replace(/\+.*$/, '').split(/[._\-\s]+/).filter(Boolean);
  const name = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ').slice(0, 100);
  return name || local.slice(0, 100);
}

/** Exchanges a code for a session; creates the user and accepts invites on first sign-in. */
export async function verifyLoginCode(core: Core, rawEmail: unknown, rawCode: unknown, rawName?: unknown, meta: RequestMeta = {}): Promise<{ sessionToken: string }> {
  const addr = email.parse(rawEmail);
  const code = z.string().max(20).parse(rawCode ?? '').replace(/\s/g, '');
  const name = z.string().max(100).optional().parse(rawName ?? undefined);
  const tooMany = 'Too many attempts. Try again later.';
  await core.rateLimit(`verify-ip:${ipOf(meta)}`, 60, 10 * MINUTE, tooMany);
  await core.rateLimit(`verify-email-ip:${addr}:${ipOf(meta)}`, EMAIL_ATTEMPTS_PER_DAY_PER_IP, DAY, tooMany);
  await core.rateLimit(`verify-email:${addr}`, EMAIL_ATTEMPTS_PER_DAY, DAY, tooMany);
  if (!/^\d{6}$/.test(code)) throw badCode();
  const now = core.now();
  const row = await core.k.selectFrom('login_codes').selectAll().where('email', '=', addr).where('used_at', 'is', null).where('expires_at', '>', now).orderBy('created_at', 'desc').limit(1).executeTakeFirst();
  if (!row) throw badCode();
  // Reserve one attempt before comparing. Concurrent guesses each take their own attempt, so the limit holds.
  try {
    await core.db.batch([
      core.k.updateTable('login_codes').set((eb) => ({ attempts: eb('attempts', '+', 1) })).where('id', '=', row.id).compile(),
      sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (
        SELECT 1 FROM login_codes WHERE id = ${row.id} AND used_at IS NULL AND attempts <= ${CODE_ATTEMPTS})`.compile(core.k),
    ]);
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard') throw badCode();
    throw e;
  }
  if (!timingSafeEqual(row.code_hash, await loginCodeHash(core, addr, code))) throw badCode();

  let user = await core.k.selectFrom('users').selectAll().where('email', '=', addr).executeTakeFirst();
  const statements: CompiledQuery[] = [
    // The code is single use, even when two correct submissions race.
    sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM login_codes WHERE id = ${row.id} AND used_at IS NULL)`.compile(core.k),
    core.k.updateTable('login_codes').set({ used_at: now }).where('id', '=', row.id).compile(),
  ];
  const userId = user?.id ?? uuid7(now);
  const displayName = user?.name ?? (name?.trim().slice(0, 100) || nameFromEmail(addr));
  if (!user) statements.push(core.k.insertInto('users').values({ id: userId, email: addr, name: displayName, avatar_key: null, created_at: now }).compile());
  const invites = await core.k.selectFrom('invites').selectAll().where('email', '=', addr).where('accepted_at', 'is', null).execute();
  const joinIds = new Set(invites.map((i) => i.workspace_id));
  if (!user && invites.length === 0) {
    const open = await core.k.selectFrom('workspaces').select(['id', 'settings']).execute();
    for (const w of open) if (parseSettings(w.settings).openSignups) joinIds.add(w.id);
  }
  for (const workspaceId of joinIds) {
    const invite = invites.find((i) => i.workspace_id === workspaceId);
    statements.push(...(await joinWorkspace(core, workspaceId, { id: userId, name: displayName }, invite?.role ?? 'member', now)));
    if (invite) statements.push(core.k.updateTable('invites').set({ accepted_at: now }).where('id', '=', invite.id).compile());
  }
  // Workspaces that allow this email's domain: ask to join the ones this person is not in.
  const asked: { id: string; name: string; slug: string }[] = [];
  const domain = domainOf(addr);
  const domainWorkspaces = (await core.k.selectFrom('workspaces').select(['id', 'name', 'slug', 'settings']).execute())
    .filter((w) => !joinIds.has(w.id) && parseSettings(w.settings).accessDomains.includes(domain));
  for (const w of domainWorkspaces) {
    const [member, request] = await Promise.all([
      core.k.selectFrom('members').select('left_at').where('workspace_id', '=', w.id).where('user_id', '=', userId).executeTakeFirst(),
      core.k.selectFrom('access_requests').select(['id', 'status']).where('workspace_id', '=', w.id).where('user_id', '=', userId).executeTakeFirst(),
    ]);
    if (member && member.left_at === null) continue;
    if (!request) {
      statements.push(core.k.insertInto('access_requests').values({ id: uuid7(now), workspace_id: w.id, user_id: userId, status: 'pending', created_at: now, decided_at: null, decided_by_user_id: null })
        .onConflict((oc) => oc.columns(['workspace_id', 'user_id']).doNothing()).compile());
      asked.push(w);
    } else if (request.status === 'approved') {
      // Approved before, removed since: asking again needs a new approval. A declined request stays declined.
      statements.push(core.k.updateTable('access_requests').set({ status: 'pending', created_at: now, decided_at: null, decided_by_user_id: null }).where('id', '=', request.id).where('status', '=', 'approved').compile());
      asked.push(w);
    }
  }
  try {
    await core.db.batch(statements);
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard') throw badCode();
    throw e;
  }
  user = await core.k.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow();
  for (const w of asked) core.defer(notifyAdminsOfRequest(core, w, { id: user.id, name: user.name, email: addr }));
  return { sessionToken: await createSession(core, user.id) };
}

async function notifyAdminsOfRequest(core: Core, w: { id: string }, requester: { id: string; name: string; email: string }) {
  const admins = await core.k.selectFrom('members').innerJoin('users', 'users.id', 'members.user_id').select('users.email')
    .where('members.workspace_id', '=', w.id).where('members.role', 'in', ['owner', 'admin']).where('members.left_at', 'is', null).execute();
  const ws = await mailWorkspace(core, w.id);
  await Promise.all(admins.map((a) => core.ports.mailer.send(accessRequestMail(core.ports.config.publicUrl, a.email, requester, ws))));
}

/** Ends one session and closes its realtime connections. */
export async function signOut(core: Core, token: string): Promise<void> {
  if (!token.startsWith('ses_')) return;
  const hash = await sha256(token.slice(4));
  const s = await core.k.selectFrom('sessions').select('user_id').where('token_hash', '=', hash).executeTakeFirst();
  await core.db.batch([core.k.deleteFrom('sessions').where('token_hash', '=', hash).compile()]);
  if (s) await disconnectRealtime(core, s.user_id, { sessionHash: await sessionHash(token) });
}

/** Ends every session of a person, everywhere. */
export async function signOutEverywhere(core: Core, userId: string): Promise<void> {
  await core.db.batch([core.k.deleteFrom('sessions').where('user_id', '=', userId).compile()]);
  await disconnectRealtime(core, userId, { userId });
}

async function disconnectRealtime(core: Core, userId: string, match: { userId?: string; sessionHash?: string }) {
  const realtime = core.ports.realtime;
  if (!realtime) return;
  const rows = await core.k.selectFrom('members').select('workspace_id').where('user_id', '=', userId).execute();
  core.defer(Promise.all(rows.map((r) => realtime.disconnect(r.workspace_id, match))));
}

export async function sessionUser(core: Core, token: string) {
  if (!token.startsWith('ses_')) return null;
  const s = await core.k.selectFrom('sessions').innerJoin('users', 'users.id', 'sessions.user_id').select(['users.id', 'users.email', 'users.name', 'users.avatar_key', 'users.notifications_off', 'sessions.expires_at'])
    .where('sessions.token_hash', '=', await sha256(token.slice(4))).executeTakeFirst();
  if (!s || s.expires_at < core.now()) return null;
  return { id: s.id, email: s.email, name: s.name, avatarKey: s.avatar_key, notificationsOff: parseJson<string[]>(s.notifications_off, []), sessionExpiresAt: s.expires_at };
}

/** Cron: drop expired sessions, codes and rate-limit windows. */
export async function prune(core: Core): Promise<void> {
  const now = core.now();
  await core.db.batch([
    core.k.deleteFrom('sessions').where('expires_at', '<', now).compile(),
    core.k.deleteFrom('login_codes').where('expires_at', '<', now - DAY).compile(),
    core.k.deleteFrom('rate_limits').where('window_start', '<', now - 2 * DAY).compile(),
    // A retry comes within minutes; a week keeps every honest replay and stops the table growing forever.
    core.k.deleteFrom('idempotency_keys').where('created_at', '<', now - 7 * DAY).compile(),
  ]);
}
