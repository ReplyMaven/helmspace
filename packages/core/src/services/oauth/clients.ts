import { z } from 'zod';
import type { OauthClientsTable } from '@helmspace/db';
import type { Core } from '../../core';
import { HelmspaceError } from '../../errors';
import { ipBucket, parseJson, randomToken, sha256, uuid7 } from '../../util';
import { guardedFetch } from '../safe-fetch';

const CIMD_TTL = 60 * 60 * 1000;
/**
 * Registrations per IP (/64 for IPv6) per hour. Generous on purpose: hosted apps (Claude, ChatGPT) register from a
 * few shared backend addresses, so a tight limit would block a whole team. Unused registrations are pruned daily.
 */
const DCR_PER_HOUR = 300;
/** A metadata document we fetched before stays usable this long when its host is briefly unreachable. */
const CIMD_STALE_OK = 7 * 24 * 60 * 60 * 1000;
/** Metadata documents fetched per IP per hour (cache misses only). */
const CIMD_FETCHES_PER_HOUR = 60;

/** An OAuth protocol error. `redirect` is set once the redirect URI is trusted, so the error goes back to the app. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
    readonly redirect?: string,
  ) {
    super(description);
  }
}

export const base = (core: Core) => core.ports.config.publicUrl;

export interface Client {
  id: string;
  kind: 'dcr' | 'cimd';
  name: string | null;
  redirectUris: string[];
  authMethod: OauthClientsTable['auth_method'];
  secretHash: string | null;
  /** The metadata document's host for CIMD clients; the first redirect host for registered clients (used to guess the app). */
  host: string;
}

/** The host (or custom scheme) a redirect URI sends the person back to. This is what the consent screen shows. */
export function redirectHost(uri: string): string {
  const u = safeUrl(uri);
  if (!u) return 'unknown';
  return u.host || `${u.protocol.replace(':', '')}:`;
}

const isLoopback = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
// Schemes that run code, open something other than the app, or never come back to it. Apps' own schemes stay allowed.
const BLOCKED_SCHEMES = ['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ws', 'wss', 'intent', 'mailto', 'ftp', 'tel', 'sms', 'view-source', 'filesystem'];

function safeUrl(u: string): URL | null {
  try {
    return new URL(u);
  } catch {
    return null;
  }
}

function redirectUriProblem(u: string): string | null {
  const url = safeUrl(u);
  if (!url) return `${u} is not a URL`;
  if (url.hash) return 'Redirect URIs must not have a fragment';
  if (url.username || url.password) return 'Redirect URIs must not carry a user name or password';
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (BLOCKED_SCHEMES.includes(scheme)) return `The ${scheme} scheme is not allowed`;
  if (scheme === 'http' && !isLoopback(url.hostname)) return 'http redirect URIs are only allowed for localhost';
  return null;
}

/** Exact match, except loopback redirects may use any port (RFC 8252 section 7.3). */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  const g = safeUrl(given);
  if (!g || g.protocol !== 'http:' || !isLoopback(g.hostname) || g.hash || g.username || g.password) return false;
  return registered.some((r) => {
    const u = safeUrl(r);
    return !!u && u.protocol === 'http:' && u.hostname === g.hostname && u.pathname === g.pathname && u.search === g.search;
  });
}

function toClient(row: Pick<OauthClientsTable, 'id' | 'kind' | 'name' | 'redirect_uris' | 'auth_method' | 'secret_hash'>): Client {
  const uris = parseJson<string[]>(row.redirect_uris, []);
  const first = safeUrl(uris[0] ?? '');
  const host = row.kind === 'cimd' ? new URL(row.id).host : (first?.host || first?.protocol.replace(':', '') || 'unknown');
  return { id: row.id, kind: row.kind, name: row.name, redirectUris: uris, authMethod: row.auth_method, secretHash: row.secret_hash, host };
}

const registerInput = z.object({
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
  client_name: z.string().trim().max(100).optional(),
  client_uri: z.string().url().max(2000).optional(),
  logo_uri: z.string().url().max(2000).optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  scope: z.string().optional(),
});

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;

/** RFC 7591 Dynamic Client Registration. Unused registrations are pruned after a day. */
export async function registerClient(core: Core, raw: unknown, ip: string | null) {
  const parsed = registerInput.safeParse(raw);
  if (!parsed.success) throw new OAuthError('invalid_client_metadata', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const input = parsed.data;
  for (const u of input.redirect_uris) {
    const problem = redirectUriProblem(u);
    if (problem) throw new OAuthError('invalid_redirect_uri', problem);
  }
  // RFC 7591 default is client_secret_basic.
  const method = (input.token_endpoint_auth_method ?? 'client_secret_basic') as (typeof AUTH_METHODS)[number];
  if (!AUTH_METHODS.includes(method)) throw new OAuthError('invalid_client_metadata', `token_endpoint_auth_method must be one of ${AUTH_METHODS.join(', ')}`);
  if (input.grant_types && (!input.grant_types.includes('authorization_code') || input.grant_types.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))) {
    throw new OAuthError('invalid_client_metadata', 'grant_types must be authorization_code and optionally refresh_token');
  }
  if (input.response_types && (input.response_types.length !== 1 || input.response_types[0] !== 'code')) {
    throw new OAuthError('invalid_client_metadata', 'response_types must be ["code"]');
  }
  try {
    await core.rateLimit(`dcr:${ipBucket(ip)}`, DCR_PER_HOUR, 60 * 60 * 1000);
  } catch (e) {
    if (e instanceof HelmspaceError && e.code === 'rate_limited') throw new OAuthError('invalid_request', 'Too many registrations. Try again later.', 429);
    throw e;
  }

  const now = core.now();
  const id = uuid7(now);
  const secret = method === 'none' ? null : `hsc_${randomToken()}`;
  await core.db.batch([
    core.k.insertInto('oauth_clients').values({
      id, kind: 'dcr', name: input.client_name || null, client_uri: input.client_uri ?? null, logo_uri: input.logo_uri ?? null,
      redirect_uris: JSON.stringify(input.redirect_uris), auth_method: method, secret_hash: secret ? await sha256(secret) : null,
      created_at: now, fetched_at: null, last_used_at: null,
    }).compile(),
  ]);
  return {
    client_id: id,
    client_id_issued_at: Math.floor(now / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    redirect_uris: input.redirect_uris,
    ...(input.client_name ? { client_name: input.client_name } : {}),
    ...(input.client_uri ? { client_uri: input.client_uri } : {}),
    ...(input.logo_uri ? { logo_uri: input.logo_uri } : {}),
    token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  };
}

const cimdDoc = z.object({
  client_id: z.string(),
  client_name: z.string().max(100).optional(),
  client_uri: z.string().max(2000).optional(),
  logo_uri: z.string().max(2000).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(20),
  token_endpoint_auth_method: z.string().optional(),
});

/** Client ID Metadata Document: the client_id is an https URL serving the client's metadata. */
async function cimdClient(core: Core, clientId: string, ip: string | null): Promise<Client> {
  const url = safeUrl(clientId);
  // Dot segments are checked in the id as given: URL parsing has already resolved them (%2e too) in url.pathname.
  const rawPath = clientId.replace(/^[a-z]+:\/\/[^/?#]*/i, '').split(/[?#]/)[0] ?? '';
  if (!url || url.protocol !== 'https:' || url.hash || url.username || url.password || url.pathname === '/' || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(rawPath)) {
    throw new OAuthError('invalid_client', 'client_id is not a valid client metadata document URL');
  }
  const now = core.now();
  const cached = await core.k.selectFrom('oauth_clients').selectAll().where('id', '=', clientId).where('kind', '=', 'cimd').executeTakeFirst();
  if (cached && (cached.fetched_at ?? 0) > now - CIMD_TTL) return toClient(cached);

  const loaded = await loadCimd(core, clientId, ip);
  if ('error' in loaded) {
    // The host is down, the document broke, or too many fetches: keep using what we had, and back off for 5 minutes.
    if (cached && (cached.fetched_at ?? 0) > now - CIMD_STALE_OK) {
      const backoff = now - CIMD_TTL + 5 * 60 * 1000;
      await core.db.batch([core.k.updateTable('oauth_clients').set({ fetched_at: backoff }).where('id', '=', clientId).compile()]);
      return toClient(cached);
    }
    throw new OAuthError('invalid_client', loaded.error, loaded.status);
  }
  const values = { ...loaded.values, fetched_at: now };
  const row = { id: clientId, kind: 'cimd' as const, auth_method: 'none' as const, secret_hash: null, created_at: now, last_used_at: null, ...values };
  await core.db.batch([core.k.insertInto('oauth_clients').values(row).onConflict((oc) => oc.column('id').doUpdateSet(values)).compile()]);
  return toClient(row);
}

async function loadCimd(core: Core, clientId: string, ip: string | null):
  Promise<{ values: { name: string | null; client_uri: string | null; logo_uri: string | null; redirect_uris: string } } | { error: string; status: number }> {
  try {
    await core.rateLimit(`cimd:${ipBucket(ip)}`, CIMD_FETCHES_PER_HOUR, 60 * 60 * 1000);
  } catch (e) {
    if (e instanceof HelmspaceError && e.code === 'rate_limited') return { error: 'Too many new apps from this address. Try again later.', status: 429 };
    throw e;
  }
  let doc: z.infer<typeof cimdDoc>;
  try {
    // Metadata documents must be served directly: no redirects are followed.
    const res = await guardedFetch(core, clientId, 16 * 1024, { redirects: 0 });
    const parsed = cimdDoc.safeParse(JSON.parse(new TextDecoder().decode(res.bytes)));
    if (!parsed.success) throw new Error('invalid document');
    doc = parsed.data;
  } catch {
    return { error: 'Could not load the client metadata document', status: 400 };
  }
  if (doc.client_id !== clientId) return { error: 'The metadata document has a different client_id', status: 400 };
  if (doc.token_endpoint_auth_method && doc.token_endpoint_auth_method !== 'none') {
    return { error: 'Only public clients (token_endpoint_auth_method "none") are supported with metadata documents', status: 400 };
  }
  for (const u of doc.redirect_uris) if (redirectUriProblem(u)) return { error: `Invalid redirect URI in metadata document: ${u}`, status: 400 };
  return { values: { name: doc.client_name ?? null, client_uri: doc.client_uri ?? null, logo_uri: doc.logo_uri ?? null, redirect_uris: JSON.stringify(doc.redirect_uris) } };
}

export async function resolveClient(core: Core, clientId: string, ip: string | null = null): Promise<Client | null> {
  if (clientId.startsWith('https://')) return cimdClient(core, clientId, ip);
  const row = await core.k.selectFrom('oauth_clients').selectAll().where('id', '=', clientId).where('kind', '=', 'dcr').executeTakeFirst();
  return row ? toClient(row) : null;
}
