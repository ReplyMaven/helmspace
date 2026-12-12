import { sql } from 'kysely';
import { z } from 'zod';
import type { Core } from '../../core';
import { DEFAULT_AGENT_SCOPES, isAdmin, parseScopes, SCOPES, type Principal, type Scope } from '../../principal';
import { randomToken, sha256, uuid7 } from '../../util';
import { myWorkspaces, userPrincipal } from '../people';
import { expireOrphanQuestions } from '../runners';
import { base, OAuthError, redirectMatches, resolveClient, type Client } from './clients';

const CODE_TTL = 5 * 60 * 1000;

export const APPS = ['claude', 'grokbot', 'muse', 'dots', 'other'] as const;
export type AgentApp = (typeof APPS)[number];
export const APP_LABELS: Record<AgentApp, string> = { claude: 'Claude', grokbot: 'Grok Bot', muse: 'Muse', dots: 'Dots', other: 'Other' };

export function serverMetadata(core: Core) {
  const b = base(core);
  const methods = ['none', 'client_secret_post', 'client_secret_basic'];
  return {
    issuer: b,
    authorization_endpoint: `${b}/oauth/authorize`,
    token_endpoint: `${b}/oauth/token`,
    registration_endpoint: `${b}/oauth/register`,
    revocation_endpoint: `${b}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: methods,
    revocation_endpoint_auth_methods_supported: methods,
    scopes_supported: [...SCOPES],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

const resourceUrl = (core: Core, slug: string) => `${base(core)}/mcp/${slug}`;

/** RFC 9728 metadata for a workspace's MCP URL. Does not reveal whether the workspace exists. */
export function resourceMetadata(core: Core, slug: string) {
  return {
    resource: resourceUrl(core, slug),
    authorization_servers: [base(core)],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Helmspace',
  };
}

function slugFromResource(core: Core, resource: string): string | null {
  const prefix = `${base(core)}/mcp/`;
  if (!resource.startsWith(prefix)) return null;
  const slug = resource.slice(prefix.length).replace(/\/$/, '');
  return /^[a-z0-9-]{1,64}$/.test(slug) ? slug : null;
}

export interface AuthRequest {
  client: Client;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
  /** Scopes the app asked for (known ones only), or the defaults. */
  scopes: Scope[];
  /** Workspace named by the RFC 8707 resource parameter, if any. */
  resourceSlug: string | undefined;
}

/** Builds the redirect back to the app with an error, or with a code. */
function redirectTo(core: Core, uri: string, params: Record<string, string | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  u.searchParams.set('iss', base(core));
  return u.toString();
}

export function errorRedirect(core: Core, req: Pick<AuthRequest, 'redirectUri' | 'state'>, error: string, description: string): string {
  return redirectTo(core, req.redirectUri, { error, error_description: description, state: req.state });
}

/**
 * Validates /oauth/authorize parameters. Errors before the redirect URI is trusted are shown on our page;
 * later ones carry `redirect` so the app gets them.
 */
export async function parseAuthorizeRequest(core: Core, q: Record<string, string | undefined>, ip: string | null = null): Promise<AuthRequest> {
  if (!q.client_id) throw new OAuthError('invalid_request', 'The app did not send a client_id.');
  const client = await resolveClient(core, q.client_id, ip);
  if (!client) throw new OAuthError('invalid_client', 'This app is not registered. Try connecting again from the app.');
  let redirectUri = q.redirect_uri;
  if (!redirectUri) {
    if (client.redirectUris.length !== 1) throw new OAuthError('invalid_request', 'The app did not send a redirect_uri.');
    redirectUri = client.redirectUris[0]!;
  }
  if (!redirectMatches(client.redirectUris, redirectUri)) throw new OAuthError('invalid_request', 'The redirect URI does not match what the app registered.');

  const fail = (error: string, description: string) =>
    new OAuthError(error, description, 400, errorRedirect(core, { redirectUri: redirectUri!, state: q.state }, error, description));
  if (q.response_type !== 'code') throw fail('unsupported_response_type', 'response_type must be code');
  if (!q.code_challenge || q.code_challenge_method !== 'S256') throw fail('invalid_request', 'PKCE with code_challenge_method S256 is required');
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(q.code_challenge)) throw fail('invalid_request', 'code_challenge is malformed');
  let resourceSlug: string | undefined;
  if (q.resource) {
    const slug = slugFromResource(core, q.resource);
    if (!slug) throw fail('invalid_target', 'resource must be a Helmspace workspace MCP URL');
    resourceSlug = slug;
  }
  const requested = parseScopes(q.scope ?? '');
  return { client, redirectUri, state: q.state, codeChallenge: q.code_challenge, scopes: requested.length ? requested : [...DEFAULT_AGENT_SCOPES], resourceSlug };
}

function inferApp(client: Pick<Client, 'name' | 'host'>): AgentApp {
  const s = `${client.name ?? ''} ${client.host}`.toLowerCase();
  if (/claude|anthropic/.test(s)) return 'claude';
  if (/grok/.test(s)) return 'grokbot';
  if (/\bmuse\b/.test(s)) return 'muse';
  if (/\bdots\b/.test(s)) return 'dots';
  return 'other';
}

interface ConsentAgent {
  id: string; name: string; app: string; status: string;
  /** Connected before from this same app (client id). */
  usedThisApp: boolean;
  /** Connected by the person on the consent screen. Only these are pre-selected. */
  approvedByMe: boolean;
  approvedByName: string;
}

export type ConsentContext =
  | { step: 'workspace'; workspaces: { id: string; slug: string; name: string; logoUrl: string | null }[] }
  | {
      step: 'consent';
      workspace: { id: string; slug: string; name: string };
      principal: Principal;
      canCreate: boolean;
      agents: ConsentAgent[];
      suggestedName: string;
      suggestedApp: AgentApp;
      schedulesRequested: boolean;
    };

/** What the consent screen shows: which workspace, and whether to add a new assignee or reconnect one. */
export async function consentContext(core: Core, userId: string, req: AuthRequest, pickedWorkspace?: string): Promise<ConsentContext> {
  const workspaces = await myWorkspaces(core, userId);
  if (workspaces.length === 0) throw new OAuthError('access_denied', 'You are not a member of any workspace yet.');
  const slug = req.resourceSlug ?? pickedWorkspace ?? (workspaces.length === 1 ? workspaces[0]!.slug : undefined);
  if (!slug) return { step: 'workspace', workspaces: workspaces.map((w) => ({ id: w.id, slug: w.slug, name: w.name, logoUrl: w.logoUrl })) };
  const ws = workspaces.find((w) => w.slug === slug);
  if (!ws) throw new OAuthError('access_denied', 'You are not a member of the workspace this app is connecting to. Sign in with another email.');
  const principal = await userPrincipal(core, userId, ws.id);
  const settings = await core.settings(ws.id);
  // Members reconnect active agents they connected themselves. Admins also reconnect a suspended agent: that is how
  // one whose person left is approved again. A teammate's working agent is not theirs to take.
  let q = core.k.selectFrom('agents').innerJoin('users', 'users.id', 'agents.approved_by_user_id')
    .select(['agents.id', 'agents.display_name', 'agents.app', 'agents.status', 'agents.oauth_client_id', 'agents.approved_by_user_id', 'users.name as approver'])
    .where('agents.workspace_id', '=', ws.id).where('agents.status', '!=', 'revoked')
    // Agents added under another agent's sign-in have none of their own to reconnect.
    .where('agents.connection_agent_id', 'is', null);
  q = isAdmin(principal)
    ? q.where((w) => w.or([w('agents.approved_by_user_id', '=', userId), w('agents.status', '=', 'suspended')]))
    : q.where('agents.approved_by_user_id', '=', userId).where('agents.status', '=', 'active');
  const agents = (await q.orderBy('agents.created_at').execute()).map((a) => ({
    id: a.id, name: a.display_name, app: a.app, status: a.status, usedThisApp: a.oauth_client_id === req.client.id,
    approvedByMe: a.approved_by_user_id === userId, approvedByName: a.approver,
  }));
  const suggestedApp = inferApp(req.client);
  return {
    step: 'consent',
    workspace: { id: ws.id, slug: ws.slug, name: ws.name },
    principal,
    canCreate: isAdmin(principal) || settings.membersCanConnectAgents,
    agents,
    suggestedName: req.client.name ?? (suggestedApp === 'other' ? 'Agent' : APP_LABELS[suggestedApp]),
    suggestedApp,
    schedulesRequested: req.scopes.includes('schedules:write'),
  };
}

/** How long a consent page can be submitted after it was shown. */
const CONSENT_TTL = 60 * 60 * 1000;

/**
 * Ties the consent form to the signed-in session and to everything this request asks for (scopes, workspace, state),
 * and to the time it was shown, so it cannot be posted from elsewhere, changed, or kept for later.
 */
const consentData = async (sessionToken: string, req: AuthRequest, issuedAt: number) =>
  ['consent', await sha256(sessionToken), req.client.id, req.redirectUri, req.codeChallenge, req.scopes.join(' '), req.resourceSlug ?? '', req.state ?? '', issuedAt].join('\n');

export async function consentToken(core: Core, sessionToken: string, req: AuthRequest, issuedAt = core.now()): Promise<string> {
  return `${issuedAt}.${await core.sign(await consentData(sessionToken, req, issuedAt))}`;
}

export async function checkConsentToken(core: Core, sessionToken: string, req: AuthRequest, token: string | undefined): Promise<boolean> {
  // Exactly "<issuedAt>.<signature>": nothing before, after or between.
  const parts = token?.split('.') ?? [];
  if (parts.length !== 2) return false;
  const [at = '', signature = ''] = parts;
  const issuedAt = Number(at);
  if (!/^\d+$/.test(at) || !signature || !Number.isSafeInteger(issuedAt) || issuedAt > core.now() || core.now() - issuedAt > CONSENT_TTL) return false;
  return core.verify(await consentData(sessionToken, req, issuedAt), signature);
}

const approveInput = z.object({
  workspace: z.string().min(1),
  /** 'new' or the id of an agent to reconnect as. Name and app apply to a new agent. */
  assignee: z.string().min(1),
  name: z.string().trim().max(80).optional(),
  app: z.enum(APPS).default('other'),
  schedules: z.boolean().default(false),
});

/** The person approved: create or reconnect the agent and return the redirect carrying the code. */
export async function approve(core: Core, userId: string, req: AuthRequest, raw: z.input<typeof approveInput>): Promise<string> {
  const input = approveInput.parse(raw);
  const ctx = await consentContext(core, userId, req, input.workspace);
  if (ctx.step !== 'consent') throw new OAuthError('invalid_request', 'Pick a workspace first.');
  if (ctx.workspace.slug !== input.workspace) throw new OAuthError('invalid_request', 'This app is connecting to a different workspace.');
  const p = ctx.principal;
  // Scheduled tasks only when the app asked for them and the person ticked the box.
  const scopes = req.scopes.filter((s) => s !== 'schedules:write' || input.schedules);
  const now = core.now();
  const b = core.batch(p);
  const admin = isAdmin(p);
  // The person is still a member (and still an admin if that is what allowed this), checked when the batch runs.
  b.guard(sql`EXISTS (SELECT 1 FROM members WHERE workspace_id = ${p.workspaceId} AND user_id = ${userId} AND left_at IS NULL
    ${admin ? sql`AND role IN ('owner', 'admin')` : sql``})`);
  let agentId: string;
  if (input.assignee === 'new') {
    if (!ctx.canCreate) throw new OAuthError('access_denied', 'Only admins can connect new agents in this workspace.');
    const name = input.name || ctx.suggestedName;
    agentId = uuid7(now);
    b.add(core.k.insertInto('agents').values({ id: agentId, workspace_id: p.workspaceId, display_name: name, app: input.app, oauth_client_id: req.client.id, approved_by_user_id: userId, scopes: scopes.join(' '), status: 'active', created_at: now, last_seen_at: null, connection_agent_id: null, handle: null }));
    b.add(core.k.insertInto('actors').values({ id: uuid7(now), workspace_id: p.workspaceId, kind: 'agent', user_id: null, agent_id: agentId, display_name: name, created_at: now }));
    b.event('agent_connected', null, { agentId, name, app: input.app });
  } else {
    const existing = ctx.agents.find((a) => a.id === input.assignee);
    if (!existing) throw new OAuthError('access_denied', 'You cannot reconnect that agent.');
    agentId = existing.id;
    // Still theirs to reconnect when the batch runs: an admin's own or a suspended one; for members, their own active agent.
    b.guard(admin
      ? sql`EXISTS (SELECT 1 FROM agents WHERE id = ${agentId} AND status != 'revoked' AND (approved_by_user_id = ${userId} OR status = 'suspended'))`
      : sql`EXISTS (SELECT 1 FROM agents WHERE id = ${agentId} AND status = 'active' AND approved_by_user_id = ${userId})`);
    // Event subscriptions and wake-up links the previous person set up point at their apps. Run before the agents
    // change hands, or they would start carrying what the new person can see (private projects included).
    const previous = core.k.selectFrom('agents').select('id').where('approved_by_user_id', '!=', userId)
      .where((w) => w.or([w('id', '=', agentId), w('connection_agent_id', '=', agentId)]));
    b.add(core.k.deleteFrom('event_subscriptions').where('agent_id', 'in', previous));
    b.add(core.k.deleteFrom('agent_wakeups').where('agent_id', 'in', previous));
    // A machine the previous person set up to start them goes too; its sign-in is revoked with their others below.
    b.add(core.k.deleteFrom('agent_runners').where('agent_id', 'in', previous));
    b.add(core.k.updateTable('agents').set({ status: 'active', approved_by_user_id: userId, scopes: scopes.join(' '), oauth_client_id: req.client.id }).where('id', '=', agentId));
    // The agents added under it work through this sign-in: they come back with it, for the same person and scopes.
    b.add(core.k.updateTable('agents').set({ status: 'active', approved_by_user_id: userId, scopes: scopes.join(' ') })
      .where('connection_agent_id', '=', agentId).where('status', '!=', 'revoked'));
    // An agent sees what the person who connected it sees. When someone else reconnects it, connections the previous
    // person made end here: their app tokens must never start seeing what the new person sees.
    b.add(core.k.updateTable('oauth_grants').set({ revoked_at: now, retry_response: null })
      .where('user_id', '!=', userId).where('revoked_at', 'is', null)
      .where((w) => w.or([w('agent_id', '=', agentId), w('agent_id', 'in', (eb) => eb.selectFrom('agents').select('id').where('connection_agent_id', '=', agentId))])));
    b.event('agent_reconnected', null, { agentId });
  }
  const code = randomToken();
  b.add(core.k.insertInto('oauth_codes').values({
    code_hash: await sha256(code), client_id: req.client.id, grant_id: uuid7(now), workspace_id: p.workspaceId, agent_id: agentId, user_id: userId,
    redirect_uri: req.redirectUri, code_challenge: req.codeChallenge, scopes: scopes.join(' '), resource: resourceUrl(core, ctx.workspace.slug),
    created_at: now, expires_at: now + CODE_TTL, used_at: null,
  }));
  await b.commit();
  await expireOrphanQuestions(core, p);
  return redirectTo(core, req.redirectUri, { code, state: req.state });
}
