import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { oauth, secrets } from '@helmspace/core';
import { makeCore } from '../src';
import { bootstrap, ok } from './helpers';

/** The test Worker runs with env.SIGNING_SECRET; a rotation replaces it with NEW and keeps it as the previous one. */
const OLD = env.SIGNING_SECRET;
const NEW = 'a-new-signing-secret-0123456789abcdef-0001';
const SHARE = 'task-share-token';

/** A task shared with a public link, its token sealed with the old secret. */
async function sharedTask() {
  const { ws, owner } = await bootstrap();
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Launch page' } });
  const shared = await ok(`/api/w/${ws}/tasks/${task.id}/share`, { token: owner, body: {} });
  const sealed = async () => (await makeCore(env).k.selectFrom('task_shares').select('token').where('task_id', '=', task.id).executeTakeFirstOrThrow()).token;
  return { token: new URL(shared.url).pathname.split('/')[2]!, sealed };
}

describe('rotating the signing secret', () => {
  it('opens what the old secret sealed, re-seals it with the new one, and then needs only the new one', async () => {
    const { token, sealed } = await sharedTask();
    const rotating = makeCore({ ...env, SIGNING_SECRET: NEW, SIGNING_SECRET_PREVIOUS: OLD });
    expect(await rotating.unseal(SHARE, await sealed())).toBe(token);

    expect(await secrets.resealStored(rotating)).toEqual({ resealed: 1, unreadable: 0 });
    expect(await secrets.resealStored(rotating)).toEqual({ resealed: 0, unreadable: 0 });

    // The old secret can go: the new one alone opens it, and the old one no longer does.
    expect(await makeCore({ ...env, SIGNING_SECRET: NEW }).unseal(SHARE, await sealed())).toBe(token);
    expect(await makeCore(env).unseal(SHARE, await sealed())).toBeNull();
  });

  it('does nothing without a previous secret, and counts what neither secret opens', async () => {
    const { sealed } = await sharedTask();
    const before = await sealed();
    expect(await secrets.resealStored(makeCore(env))).toEqual({ resealed: 0, unreadable: 0 });
    const wrong = makeCore({ ...env, SIGNING_SECRET: NEW, SIGNING_SECRET_PREVIOUS: 'not-the-secret-it-was-sealed-with' });
    expect(await secrets.resealStored(wrong)).toEqual({ resealed: 0, unreadable: 1 });
    expect(await sealed()).toBe(before);
  });

  it('accepts links and codes signed with the old secret, and signs new ones with the new secret', async () => {
    const sig = await makeCore(env).sign('file:att_1:1780000000000');
    const rotating = makeCore({ ...env, SIGNING_SECRET: NEW, SIGNING_SECRET_PREVIOUS: OLD });
    expect(await rotating.verify('file:att_1:1780000000000', sig)).toBe(true);
    expect(await rotating.verify('file:att_2:1780000000000', sig)).toBe(false);
    const after = makeCore({ ...env, SIGNING_SECRET: NEW });
    expect(await after.verify('file:att_1:1780000000000', sig)).toBe(false);
    expect(await rotating.sign('x')).toBe(await after.sign('x'));
  });

  it('takes a consent form signed with the old secret, and only in its exact form', async () => {
    const req = { client: { id: 'client-1' }, redirectUri: 'http://localhost:4567/callback', codeChallenge: 'abc', scopes: ['tasks:read'], resourceSlug: null, state: 's' } as unknown as Parameters<typeof oauth.consentToken>[2];
    const old = makeCore(env);
    const token = await oauth.consentToken(old, 'ses_1', req);
    const rotating = makeCore({ ...env, SIGNING_SECRET: NEW, SIGNING_SECRET_PREVIOUS: OLD });
    expect(await oauth.checkConsentToken(rotating, 'ses_1', req, token)).toBe(true);
    expect(await oauth.checkConsentToken(rotating, 'ses_2', req, token)).toBe(false);
    for (const bad of [`${token}.extra`, `.${token}`, token.replace('.', '..'), token.split('.')[0]!, `${token.split('.')[0]}.`]) {
      expect(await oauth.checkConsentToken(rotating, 'ses_1', req, bad), bad).toBe(false);
    }
  });
});
