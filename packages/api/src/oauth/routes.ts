import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { ZodError } from 'zod';
import { auth, HelmspaceError, oauth, runners } from '@helmspace/core';
import { parseJsonObject } from '../json';
import { clientIp, currentUser, endSession, startSession, type CoreEnv } from '../session';
import {
  authorizePath, codePage, consentPage, errorPage, NO_STORE, runnerCodePage, runnerDonePage, runnerLinkPage, runnerNoAgentPage, runnerPath, signInPage,
} from './pages';

/** Parameters of the authorization request, carried through the sign-in and consent forms. */
const AUTH_PARAMS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;

function authParams(src: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(AUTH_PARAMS.map((k) => [k, src[k]]));
}

/** What the runner opens the link page with, carried through sign-in and the form. */
const LINK_PARAMS = ['challenge', 'state', 'port'] as const;

function linkParams(src: Record<string, string | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(LINK_PARAMS.map((k) => [k, src[k] || undefined]));
}

/** Only ever return to our own authorize or runner page after signing in. */
const safeNext = (next: string | undefined) => (next && (next.startsWith('/oauth/authorize?') || next.startsWith('/oauth/runner?')) ? next : '/oauth/authorize');

async function form(c: Context): Promise<Record<string, string | undefined>> {
  if ((c.req.header('Content-Type') ?? '').includes('application/json')) {
    const obj = parseJsonObject(await c.req.text());
    // A JSON null is a missing value, not the text "null".
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, typeof v === 'string' ? v : v === undefined || v === null ? undefined : String(v)]));
  }
  const body = await c.req.parseBody();
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === 'string' ? v : undefined]));
}

function jsonError(c: Context, e: unknown) {
  if (e instanceof oauth.OAuthError) {
    return c.json({ error: e.error, error_description: e.description }, e.status as 400, { ...NO_STORE, ...(e.status === 401 ? { 'WWW-Authenticate': 'Basic realm="helmspace"' } : {}) });
  }
  if (e instanceof HelmspaceError) return c.json({ error: 'invalid_request', error_description: e.message }, e.status as 400, { ...NO_STORE, ...(e.status === 429 ? { 'Retry-After': '60' } : {}) });
  console.error('oauth', e);
  return c.json({ error: 'server_error', error_description: 'Something went wrong' }, 500, NO_STORE);
}

/**
 * Errors on the HTML pages render as a page, never as JSON. A failed authorization request is never redirected
 * straight to its redirect URI (anyone can register one, RFC 9700 4.11.2); the page offers a link back instead.
 */
function htmlError(e: unknown, c: Context) {
  if (e instanceof oauth.OAuthError) return errorPage(c, e.description, e.status, e.redirect ? { backUrl: e.redirect } : {});
  if (e instanceof HelmspaceError) return errorPage(c, e.message, e.status);
  if (e instanceof ZodError) return errorPage(c, 'This request is missing something or has a value that isn’t allowed.', 400);
  console.error('oauth', e);
  return errorPage(c, 'Something went wrong. Try again.', 500);
}

/** Shared by GET (first visit) and POST (consent submitted). */
async function authorize(c: Context<CoreEnv>, params: Record<string, string | undefined>, submitted?: Record<string, string | undefined>) {
  const core = c.var.core;
  const req = await oauth.parseAuthorizeRequest(core, params, clientIp(c));
  const signedIn = await currentUser(c);
  if (!signedIn) return signInPage(c, authorizePath(authParams(params)));
  const { token, user } = signedIn;
  if (!submitted) return consentPage(c, req, token, user, authParams(params), params.workspace);

  if (!(await oauth.checkConsentToken(core, token, req, submitted.csrf))) return errorPage(c, 'This page expired. Start connecting again from the app.', 403);
  if (submitted.action !== 'approve') return c.redirect(oauth.errorRedirect(core, req, 'access_denied', 'The person cancelled'), 303);
  if (!submitted.assignee) return errorPage(c, 'Choose who the agent shows up as.', 400);
  try {
    const url = await oauth.approve(core, user.id, req, {
      workspace: submitted.workspace ?? '',
      assignee: submitted.assignee,
      ...(submitted.name ? { name: submitted.name } : {}),
      ...(submitted.app ? { app: submitted.app as oauth.AgentApp } : {}),
      schedules: submitted.schedules === 'on',
    });
    return c.redirect(url, 303);
  } catch (e) {
    if (e instanceof oauth.OAuthError) return errorPage(c, e.description, 403);
    throw e;
  }
}

/** Back to the runner on the person's own machine: the browser goes to 127.0.0.1, where only that runner listens. */
const toRunner = (req: runners.LinkRequest, fields: Record<string, string>) =>
  `http://127.0.0.1:${req.port}/callback?${new URLSearchParams({ ...fields, state: req.state })}`;

/**
 * The page the Helmspace runner opens to link its folder to an agent. The person picks one of their own Claude agents;
 * the code made for it is bound to the runner's PKCE challenge, and goes back to the runner on 127.0.0.1 (or is shown,
 * to paste there). Shared by GET (first visit) and POST (the form).
 */
async function runnerLink(c: Context<CoreEnv>, params: Record<string, string | undefined>, submitted?: Record<string, string | undefined>) {
  const core = c.var.core;
  const req = runners.parseLinkRequest(params);
  const next = runnerPath(linkParams(params));
  const signedIn = await currentUser(c);
  if (!signedIn) return signInPage(c, next);
  const { token, user } = signedIn;
  if (!submitted) {
    const agents = await runners.linkableAgents(core, user.id);
    if (agents.length === 0) return runnerNoAgentPage(c, user.email, next);
    return runnerLinkPage(c, { agents, params: linkParams(params), csrf: await runners.linkToken(core, token, req), email: user.email });
  }
  if (!(await runners.checkLinkToken(core, token, req, submitted.csrf))) return errorPage(c, 'This page expired. Run the command on your machine again.', 403);
  if (submitted.action !== 'approve') return req.port ? c.redirect(toRunner(req, { error: 'cancelled' }), 303) : runnerDonePage(c, false);
  const level = submitted.access === undefined ? runners.DEFAULT_ACCESS : runners.accessLevelInput.parse(submitted.access);
  const made = await runners.startPairing(core, user.id, submitted.agent ?? '', req, level, submitted.harness === 'on');
  return req.port ? c.redirect(toRunner(req, { code: made.code }), 303) : runnerCodePage(c, made.code, made.agent.name);
}

export function oauthRoutes() {
  const app = new Hono<CoreEnv>();
  const open = cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type', 'MCP-Protocol-Version'], allowMethods: ['GET', 'POST', 'OPTIONS'], maxAge: 86400 });
  app.use('/.well-known/*', open);
  app.use('/oauth/register', open);
  app.use('/oauth/token', open);
  app.use('/oauth/revoke', open);

  const serverMeta = (c: Context<CoreEnv>) => c.json(oauth.serverMetadata(c.var.core), 200, { 'Cache-Control': 'public, max-age=3600' });
  app.get('/.well-known/oauth-authorization-server', serverMeta);
  app.get('/.well-known/oauth-authorization-server/*', serverMeta);
  app.get('/.well-known/openid-configuration', serverMeta);
  app.get('/.well-known/oauth-protected-resource/mcp/:ws', (c) => c.json(oauth.resourceMetadata(c.var.core, c.req.param('ws')), 200, { 'Cache-Control': 'public, max-age=3600' }));

  app.post('/oauth/register', async (c) => {
    try {
      return c.json(await oauth.registerClient(c.var.core, parseJsonObject(await c.req.text()), clientIp(c)), 201, NO_STORE);
    } catch (e) {
      return jsonError(c, e);
    }
  });

  app.post('/oauth/token', async (c) => {
    try {
      return c.json(await oauth.token(c.var.core, { basic: oauth.parseBasic(c.req.header('Authorization')), form: await form(c), ip: clientIp(c) }), 200, NO_STORE);
    } catch (e) {
      return jsonError(c, e);
    }
  });

  app.post('/oauth/revoke', async (c) => {
    try {
      await oauth.revoke(c.var.core, { basic: oauth.parseBasic(c.req.header('Authorization')), form: await form(c), ip: clientIp(c) });
      return c.body(null, 200, NO_STORE);
    } catch (e) {
      return jsonError(c, e);
    }
  });

  const pages = new Hono<CoreEnv>();
  pages.onError(htmlError);

  pages.get('/oauth/authorize', (c) => authorize(c, c.req.query()));
  pages.post('/oauth/authorize', async (c) => {
    const f = await form(c);
    return authorize(c, f, f);
  });

  pages.get('/oauth/runner', (c) => runnerLink(c, c.req.query()));
  pages.post('/oauth/runner', async (c) => {
    const f = await form(c);
    return runnerLink(c, f, f);
  });
  pages.get('/oauth/runner/done', (c) => runnerDonePage(c, c.req.query('linked') !== '0'));

  pages.post('/oauth/signin/code', async (c) => {
    const f = await form(c);
    const next = safeNext(f.next);
    try {
      await auth.requestLoginCode(c.var.core, f.email ?? '', { ip: clientIp(c) });
    } catch (e) {
      // The email is the only field validated here.
      if (e instanceof ZodError) return signInPage(c, next, { email: f.email ?? '', error: 'Enter a valid email address.', status: 400 });
      if (e instanceof HelmspaceError) return signInPage(c, next, { email: f.email ?? '', error: e.message, status: e.status });
      throw e;
    }
    return codePage(c, next, (f.email ?? '').trim().toLowerCase());
  });

  pages.post('/oauth/signin/verify', async (c) => {
    const f = await form(c);
    const next = safeNext(f.next);
    try {
      await startSession(c, c.var.core, { email: f.email ?? '', code: f.code ?? '' });
    } catch (e) {
      if (e instanceof ZodError) return codePage(c, next, f.email ?? '', 'That code did not work. Check it, or request a new one.');
      if (e instanceof HelmspaceError) return codePage(c, next, f.email ?? '', e.message);
      throw e;
    }
    return c.redirect(next, 303);
  });

  pages.post('/oauth/signout', async (c) => {
    const f = await form(c);
    await endSession(c, c.var.core);
    return c.redirect(safeNext(f.next), 303);
  });

  return app.route('/', pages);
}
