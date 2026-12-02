import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { auth, HelmspaceError, people, type Core, type Principal } from '@helmspace/core';

export type CoreEnv = { Variables: { core: Core } };

/**
 * People's sessions live only in an HttpOnly cookie, never in a response body or a bearer token. On https the
 * `__Host-` prefix pins it to this exact origin (Secure, Path=/, no Domain), so sibling subdomains cannot set or overwrite it.
 */
const cookie = (publicUrl: string) =>
  publicUrl.startsWith('https://') ? { name: '__Host-helmspace_session', secure: true } : { name: 'helmspace_session', secure: false };

const sessionToken = (c: Context, publicUrl: string) => getCookie(c, cookie(publicUrl).name) ?? null;

export function setSession(c: Context, publicUrl: string, token: string): void {
  const { name, secure } = cookie(publicUrl);
  setCookie(c, name, token, { httpOnly: true, secure, sameSite: 'Lax', path: '/', maxAge: 30 * 86400 });
}

export function clearSession(c: Context, publicUrl: string): void {
  const { name, secure } = cookie(publicUrl);
  deleteCookie(c, name, { path: '/', secure });
}

/** Exchanges an emailed code for a session on this browser, ending the session it had before. */
export async function startSession(c: Context, core: Core, input: { email: string; code: string; name?: string }): Promise<void> {
  const { publicUrl } = core.ports.config;
  const { sessionToken: token } = await auth.verifyLoginCode(core, input.email, input.code, input.name, { ip: clientIp(c) });
  const previous = sessionToken(c, publicUrl);
  if (previous) await auth.signOut(core, previous);
  setSession(c, publicUrl, token);
}

export async function endSession(c: Context, core: Core): Promise<void> {
  const { publicUrl } = core.ports.config;
  const token = sessionToken(c, publicUrl);
  if (token) await auth.signOut(core, token);
  clearSession(c, publicUrl);
}

export type SessionUser = NonNullable<Awaited<ReturnType<typeof auth.sessionUser>>>;

export async function currentUser<E extends CoreEnv>(c: Context<E>): Promise<{ token: string; user: SessionUser } | null> {
  const token = sessionToken(c, c.var.core.ports.config.publicUrl);
  const user = token ? await auth.sessionUser(c.var.core, token) : null;
  return token && user ? { token, user } : null;
}

export async function requireUser<E extends CoreEnv>(c: Context<E>): Promise<{ token: string; user: SessionUser }> {
  const session = await currentUser(c);
  if (!session) throw new HelmspaceError('unauthorized', 'Sign in first');
  return session;
}

/** Agents never come through here: they connect over OAuth and act through MCP only. */
export async function principalForUser(core: Core, user: { id: string }, workspace: string): Promise<Principal> {
  const ws = await people.workspaceBySlug(core, workspace);
  return people.userPrincipal(core, user.id, ws.id);
}

/**
 * Checks a realtime WebSocket upgrade. WebSockets are not covered by CORS: another site could open one with the
 * person's cookie, so Origin is checked first.
 */
export async function authenticateSocket<E extends CoreEnv>(c: Context<E>, workspace: string) {
  const core = c.var.core;
  if (!sameOrigin(c, core.ports.config.publicUrl)) throw new HelmspaceError('forbidden', 'Cross-site request blocked');
  const { token, user } = await requireUser(c);
  const principal = await principalForUser(core, user, workspace);
  return { workspaceId: principal.workspaceId, userId: user.id, sessionHash: await auth.sessionHash(token), expiresAt: user.sessionExpiresAt };
}

/**
 * The client IP, for per-IP rate limits. A runtime that knows it sets the `clientIp` variable: the Node server takes
 * it from the socket, or from a proxy it was told to trust, and never reads CF-Connecting-IP, which anyone can send
 * it. Otherwise (the Worker) only Cloudflare's CF-Connecting-IP counts. Without either, every request shares one
 * "unknown" bucket.
 */
export const clientIp = (c: Context): string | null => {
  const set = c.get('clientIp') as string | null | undefined;
  return set !== undefined ? set : c.req.header('CF-Connecting-IP') ?? null;
};

/**
 * Cross-site request check for cookie-authenticated, state-changing requests. Browsers always send Origin on
 * cross-site POSTs; when it is missing, Sec-Fetch-Site tells. Requests with neither come from non-browser
 * clients, which cannot carry a person's cookie by accident.
 */
export function sameOrigin(c: Context, publicUrl: string): boolean {
  const expected = new URL(publicUrl).origin;
  const origin = c.req.header('Origin');
  if (origin !== undefined) return origin === expected;
  const site = c.req.header('Sec-Fetch-Site');
  return site === undefined || site === 'same-origin' || site === 'none';
}
