import { sql } from 'kysely';
import type { Core } from '../../core';
import { HelmspaceError } from '../../errors';
import { parseScopes, type Principal } from '../../principal';
import { base64url, randomToken, sha256, timingSafeEqual, uuid7 } from '../../util';
import { OAuthError, resolveClient, type Client } from './clients';

const ACCESS_TTL = 60 * 60 * 1000;
const REFRESH_TTL = 60 * 24 * 60 * 60 * 1000;
/**
 * A retry with the just-rotated refresh token inside this window gets the same response again instead of revoking
 * the connection (lost responses, parallel refreshes).
 */
const REFRESH_GRACE = 30 * 1000;
const RETRY_PURPOSE = 'oauth-retry-response';

export interface ClientCredentials {
  /** From an HTTP Basic Authorization header, if present. */
  basic?: { id: string; secret: string };
  form: Record<string, string | undefined>;
  ip?: string | null;
}

export function parseBasic(header: string | undefined): ClientCredentials['basic'] {
  if (!header?.startsWith('Basic ')) return undefined;
  try {
    const [id, ...rest] = atob(header.slice(6).trim()).split(':');
    return { id: decodeURIComponent(id ?? ''), secret: decodeURIComponent(rest.join(':')) };
  } catch {
    return undefined;
  }
}

async function authenticateClient(core: Core, creds: ClientCredentials): Promise<Client> {
  const clientId = creds.basic?.id ?? creds.form.client_id;
  if (!clientId) throw new OAuthError('invalid_client', 'client_id is missing', 401);
  if (creds.basic && creds.form.client_id && creds.form.client_id !== creds.basic.id) throw new OAuthError('invalid_client', 'Conflicting client ids', 401);
  let client: Client | null;
  try {
    client = await resolveClient(core, clientId, creds.ip ?? null);
  } catch (e) {
    if (e instanceof OAuthError) throw new OAuthError('invalid_client', e.description, 401);
    throw e;
  }
  if (!client) throw new OAuthError('invalid_client', 'Unknown client', 401);
  if (client.authMethod !== 'none') {
    const secret = creds.basic?.secret ?? creds.form.client_secret;
    if (!secret || !client.secretHash || !timingSafeEqual(await sha256(secret), client.secretHash)) throw new OAuthError('invalid_client', 'Client authentication failed', 401);
  }
  return client;
}

/** A PKCE S256 challenge for `verifier` (RFC 7636). */
export async function s256(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** The agent must still be active and the person who approved this grant still a member. */
async function grantUsable(core: Core, workspaceId: string, agentId: string, userId: string): Promise<string | null> {
  const agent = await core.k.selectFrom('agents').select('status').where('id', '=', agentId).executeTakeFirst();
  if (!agent || agent.status !== 'active') return `This agent is ${agent?.status ?? 'gone'}. Reconnect it from the app.`;
  const member = await core.k.selectFrom('members').select('left_at').where('workspace_id', '=', workspaceId).where('user_id', '=', userId).executeTakeFirst();
  if (!member || member.left_at) return 'The person who connected this agent left the workspace. Ask someone to reconnect it.';
  return null;
}

async function newTokens() {
  const access = `hsa_${randomToken()}`;
  const refresh = `hsr_${randomToken()}`;
  return { access, refresh, accessHash: await sha256(access), refreshHash: await sha256(refresh) };
}

function tokenResponse(t: { access: string; refresh: string }, scopes: string) {
  return { access_token: t.access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: t.refresh, scope: scopes };
}

/**
 * A sign-in made without the consent screen: the Helmspace runner's, after its person asked for one in Settings and the
 * machine sent the one-time code. Returns the statements to run with whatever uses the code up, and the token response.
 * The runner refreshes it like any other sign-in.
 */
export async function mintGrant(core: Core, g: { clientName: string; workspaceId: string; agentId: string; userId: string; scopes: string; resource: string }) {
  const now = core.now();
  const t = await newTokens();
  const clientId = uuid7(now);
  const grantId = uuid7(now);
  const k = core.k;
  return {
    grantId,
    clientId,
    response: tokenResponse(t, g.scopes),
    statements: [
      // A public client with no redirect URIs: it can refresh this sign-in and never start an authorization.
      k.insertInto('oauth_clients').values({
        id: clientId, kind: 'dcr', name: g.clientName, client_uri: null, logo_uri: null, redirect_uris: '[]', auth_method: 'none', secret_hash: null,
        created_at: now, fetched_at: null, last_used_at: now,
      }).compile(),
      k.insertInto('oauth_grants').values({
        id: grantId, client_id: clientId, workspace_id: g.workspaceId, agent_id: g.agentId, user_id: g.userId, scopes: g.scopes, access_scopes: g.scopes,
        resource: g.resource, access_hash: t.accessHash, access_expires_at: now + ACCESS_TTL, refresh_hash: t.refreshHash, prev_refresh_hash: null, rotated_at: null, retry_response: null,
        refresh_expires_at: now + REFRESH_TTL, created_at: now, last_used_at: null, revoked_at: null,
      }).compile(),
    ],
  };
}

/** Revoking also drops the sealed retry response, so no copy of a revoked grant's tokens is kept. */
const revokeGrants = (core: Core) => core.k.updateTable('oauth_grants').set({ revoked_at: core.now(), retry_response: null }).where('revoked_at', 'is', null);

const revokeGrant = (core: Core, grantId: string) => core.db.batch([revokeGrants(core).where('id', '=', grantId).compile()]);

/**
 * Failed calls allowed per address in a minute. Only failures count: hosted apps refresh many people's connections
 * from a few addresses, and must never be turned away for that.
 */
const FAILED_CALLS_PER_MINUTE = 60;

/** Runs a token or revoke call, counting it against the caller's address when it fails. */
async function counted<T>(core: Core, what: string, ip: string | null | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (ip && e instanceof OAuthError) await core.rateLimit(`oauth-${what}-failed:${ip}`, FAILED_CALLS_PER_MINUTE, 60_000, 'Too many failed requests. Try again in a minute.');
    throw e;
  }
}

export async function token(core: Core, creds: ClientCredentials) {
  return counted(core, 'token', creds.ip, async () => {
    const client = await authenticateClient(core, creds);
    const f = creds.form;
    if (f.grant_type === 'authorization_code') return exchangeCode(core, client, f);
    if (f.grant_type === 'refresh_token') return refreshGrant(core, client, f);
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  });
}

async function exchangeCode(core: Core, client: Client, f: Record<string, string | undefined>) {
  if (!f.code || !f.code_verifier) throw new OAuthError('invalid_request', 'code and code_verifier are required');
  const codeHash = await sha256(f.code);
  const row = await core.k.selectFrom('oauth_codes').selectAll().where('code_hash', '=', codeHash).executeTakeFirst();
  const now = core.now();
  if (!row || row.client_id !== client.id) throw new OAuthError('invalid_grant', 'Invalid authorization code');
  if (row.used_at) {
    await revokeGrant(core, row.grant_id);
    throw new OAuthError('invalid_grant', 'Authorization code was already used');
  }
  if (row.expires_at < now) throw new OAuthError('invalid_grant', 'Authorization code expired');
  if ((f.redirect_uri ?? row.redirect_uri) !== row.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match');
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(f.code_verifier) || !timingSafeEqual(await s256(f.code_verifier), row.code_challenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
  if (f.resource && f.resource.replace(/\/$/, '') !== row.resource) throw new OAuthError('invalid_target', 'resource does not match the authorization');
  const problem = await grantUsable(core, row.workspace_id, row.agent_id, row.user_id);
  if (problem) throw new OAuthError('invalid_grant', problem);

  const t = await newTokens();
  const k = core.k;
  try {
    await core.db.batch([
      sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM oauth_codes WHERE code_hash = ${codeHash} AND used_at IS NULL)`.compile(k),
      k.updateTable('oauth_codes').set({ used_at: now }).where('code_hash', '=', codeHash).compile(),
      // Each approval is its own connection. Earlier connections of the same agent (another device, another
      // install of the same app) keep working; revoking the agent ends all of them.
      k.insertInto('oauth_grants').values({
        id: row.grant_id, client_id: client.id, workspace_id: row.workspace_id, agent_id: row.agent_id, user_id: row.user_id, scopes: row.scopes, access_scopes: row.scopes,
        resource: row.resource, access_hash: t.accessHash, access_expires_at: now + ACCESS_TTL, refresh_hash: t.refreshHash, prev_refresh_hash: null, rotated_at: null, retry_response: null,
        refresh_expires_at: now + REFRESH_TTL,
        created_at: now, last_used_at: null, revoked_at: null,
      }).compile(),
      k.updateTable('oauth_clients').set({ last_used_at: now }).where('id', '=', client.id).compile(),
    ]);
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard' || core.db.classifyError(e).kind === 'unique') {
      await revokeGrant(core, row.grant_id);
      throw new OAuthError('invalid_grant', 'Authorization code was already used');
    }
    throw e;
  }
  return tokenResponse(t, row.scopes);
}

async function refreshGrant(core: Core, client: Client, f: Record<string, string | undefined>) {
  if (!f.refresh_token) throw new OAuthError('invalid_request', 'refresh_token is required');
  const h = await sha256(f.refresh_token);
  const invalidGrant = () => new OAuthError('invalid_grant', 'Invalid or expired refresh token');

  /**
   * A refresh token that is no longer current. Right after its rotation (lost response, parallel refreshes)
   * the app gets the very same response again, so no copy of the token is ever orphaned. Any other time it
   * means the token was copied: the connection is revoked.
   */
  async function used(): Promise<ReturnType<typeof tokenResponse>> {
    const u = await core.k.selectFrom('oauth_used_refresh').innerJoin('oauth_grants', 'oauth_grants.id', 'oauth_used_refresh.grant_id')
      .select(['oauth_grants.id', 'oauth_grants.client_id', 'oauth_grants.revoked_at', 'oauth_grants.prev_refresh_hash', 'oauth_grants.rotated_at', 'oauth_grants.retry_response'])
      .where('oauth_used_refresh.hash', '=', h).executeTakeFirst();
    if (!u || u.client_id !== client.id || u.revoked_at) throw invalidGrant();
    const now = core.now();
    if (u.prev_refresh_hash === h && (u.rotated_at ?? 0) >= now - REFRESH_GRACE && u.retry_response) {
      const replay = await core.unseal(`${RETRY_PURPOSE}\n${u.id}\n${h}`, u.retry_response);
      if (replay) return JSON.parse(replay) as ReturnType<typeof tokenResponse>;
    }
    await revokeGrant(core, u.id);
    throw new OAuthError('invalid_grant', 'Refresh token was already used');
  }

  const g = await core.k.selectFrom('oauth_grants').selectAll().where('refresh_hash', '=', h).executeTakeFirst();
  if (!g) return used();
  const now = core.now();
  if (g.client_id !== client.id || g.revoked_at || g.refresh_expires_at < now) throw invalidGrant();
  // RFC 8707: a refresh can name the resource, and only the one this connection was granted for.
  if (f.resource && f.resource.replace(/\/$/, '') !== g.resource) throw new OAuthError('invalid_target', 'resource does not match the authorization');
  const problem = await grantUsable(core, g.workspace_id, g.agent_id, g.user_id);
  if (problem) throw new OAuthError('invalid_grant', problem);
  // Narrowing applies to this access token only; the connection keeps what the person approved (RFC 6749 section 6).
  let accessScopes = g.scopes;
  if (f.scope) {
    const granted = parseScopes(g.scopes);
    const asked = parseScopes(f.scope);
    if (asked.some((s) => !granted.includes(s)) || f.scope.split(/\s+/).filter(Boolean).length !== asked.length) {
      throw new OAuthError('invalid_scope', 'Cannot widen scopes on refresh');
    }
    if (asked.length) accessScopes = asked.join(' ');
  }
  const t = await newTokens();
  const response = tokenResponse(t, accessScopes);
  const k = core.k;
  try {
    await core.db.batch([
      sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM oauth_grants WHERE id = ${g.id} AND refresh_hash = ${h} AND revoked_at IS NULL)`.compile(k),
      k.updateTable('oauth_grants').set({
        access_hash: t.accessHash, access_expires_at: now + ACCESS_TTL, access_scopes: accessScopes, refresh_hash: t.refreshHash, refresh_expires_at: now + REFRESH_TTL,
        prev_refresh_hash: h, rotated_at: now, retry_response: await core.seal(`${RETRY_PURPOSE}\n${g.id}\n${h}`, JSON.stringify(response)),
      }).where('id', '=', g.id).compile(),
      k.insertInto('oauth_used_refresh').values({ hash: h, grant_id: g.id, rotated_at: now }).compile(),
    ]);
  } catch (e) {
    // Lost a race with a parallel refresh of the same token: answer with the winner's response.
    const kind = core.db.classifyError(e).kind;
    if (kind === 'guard' || kind === 'unique') return used();
    throw e;
  }
  return response;
}

/** RFC 7009. Always succeeds for an authenticated client, whether or not the token existed. */
export async function revoke(core: Core, creds: ClientCredentials): Promise<void> {
  const { client, h } = await counted(core, 'revoke', creds.ip, async () => {
    const client = await authenticateClient(core, creds);
    if (!creds.form.token) throw new OAuthError('invalid_request', 'token is required');
    return { client, h: await sha256(creds.form.token) };
  });
  await core.db.batch([
    revokeGrants(core).where((eb) => eb.or([eb('access_hash', '=', h), eb('refresh_hash', '=', h)])).where('client_id', '=', client.id).compile(),
  ]);
}

/**
 * Resolves an access token to the agent's principal for a workspace. Checked on every request, so
 * revoking an agent, or removing the person who connected it, takes effect immediately.
 */
export async function accessPrincipal(core: Core, accessToken: string, workspaceSlugOrId: string, opts: { quiet?: boolean } = {}): Promise<Principal> {
  const invalid = new HelmspaceError('unauthorized', 'Invalid or expired access token');
  if (!accessToken.startsWith('hsa_')) throw invalid;
  const row = await core.k.selectFrom('oauth_grants')
    .innerJoin('workspaces', 'workspaces.id', 'oauth_grants.workspace_id')
    .innerJoin('agents', 'agents.id', 'oauth_grants.agent_id')
    .innerJoin('actors', 'actors.agent_id', 'agents.id')
    .select(['oauth_grants.id as grantId', 'oauth_grants.access_scopes', 'oauth_grants.revoked_at', 'oauth_grants.access_expires_at', 'oauth_grants.user_id', 'oauth_grants.last_used_at',
      'oauth_grants.workspace_id', 'workspaces.slug', 'agents.id as agentId', 'agents.status', 'agents.scopes as agentScopes', 'agents.approved_by_user_id', 'actors.id as actorId', 'actors.display_name'])
    .where('oauth_grants.access_hash', '=', await sha256(accessToken)).executeTakeFirst();
  const now = core.now();
  if (!row || row.revoked_at || row.access_expires_at < now) throw invalid;
  if (workspaceSlugOrId !== row.slug && workspaceSlugOrId !== row.workspace_id) throw new HelmspaceError('unauthorized', 'This token is for another workspace');
  const member = await core.k.selectFrom('members').select(['role', 'left_at']).where('workspace_id', '=', row.workspace_id).where('user_id', '=', row.user_id).executeTakeFirst();
  // 401 rather than 403: the app should drop its tokens and send the person through connecting again.
  if (!member || member.left_at) throw new HelmspaceError('unauthorized', 'The person who connected this agent left the workspace. Ask someone to reconnect it.');
  if (row.status !== 'active') throw new HelmspaceError('unauthorized', `This agent is ${row.status}. Reconnect it from the app.`);
  // The agent acts with the access of whoever connected it last. A token from someone else's earlier connection is
  // refused, so it can never borrow the new person's view.
  if (row.user_id !== row.approved_by_user_id) throw new HelmspaceError('unauthorized', 'Someone else has since connected this agent. Reconnect it from the app.');
  // A runner asking for work (quiet) is not the agent doing something: it marks nothing, so "Active 2m ago" stays
  // about the agent's work, and the calls its sessions make through the same sign-in still count.
  if (!opts.quiet && (!row.last_used_at || row.last_used_at < now - 60_000)) {
    core.defer(core.db.batch([
      core.k.updateTable('oauth_grants').set({ last_used_at: now }).where('id', '=', row.grantId).compile(),
      core.k.updateTable('agents').set({ last_seen_at: now }).where('id', '=', row.agentId).compile(),
    ]));
  }
  // Reconnecting can narrow the agent's scopes; its older connections get no more than that.
  const agentScopes = parseScopes(row.agentScopes);
  return {
    workspaceId: row.workspace_id,
    actorId: row.actorId,
    kind: 'agent',
    displayName: row.display_name,
    agentId: row.agentId,
    grantId: row.grantId,
    ownerUserId: row.approved_by_user_id,
    role: member.role,
    scopes: parseScopes(row.access_scopes).filter((s) => agentScopes.includes(s)),
  };
}

/** Cron: drop expired codes, dead grants and registrations that never connected. */
export async function prune(core: Core): Promise<void> {
  const now = core.now();
  const day = 24 * 60 * 60 * 1000;
  const k = core.k;
  await core.db.batch([
    k.deleteFrom('oauth_codes').where('expires_at', '<', now - day).compile(),
    k.deleteFrom('oauth_used_refresh').where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_grants').select('id').whereRef('oauth_grants.id', '=', 'oauth_used_refresh.grant_id')
      .where('oauth_grants.revoked_at', 'is', null).where('oauth_grants.refresh_expires_at', '>', now)))).compile(),
    k.deleteFrom('oauth_grants').where((eb) => eb.or([eb('revoked_at', '<', now - 30 * day), eb('refresh_expires_at', '<', now - day)])).compile(),
    k.updateTable('oauth_grants').set({ retry_response: null }).where('retry_response', 'is not', null).where('rotated_at', '<', now - REFRESH_GRACE).compile(),
    k.deleteFrom('oauth_clients').where('kind', '=', 'dcr').where('created_at', '<', now - day).where('last_used_at', 'is', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_codes').select('code_hash').whereRef('oauth_codes.client_id', '=', 'oauth_clients.id')))).compile(),
    // Metadata documents that never led to a connection, or whose connections are all gone.
    k.deleteFrom('oauth_clients').where('kind', '=', 'cimd').where('created_at', '<', now - day)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_grants').select('id').whereRef('oauth_grants.client_id', '=', 'oauth_clients.id'))))
      .where((eb) => eb.not(eb.exists(eb.selectFrom('oauth_codes').select('code_hash').whereRef('oauth_codes.client_id', '=', 'oauth_clients.id')))).compile(),
  ]);
}
