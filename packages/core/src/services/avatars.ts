import { sql } from 'kysely';
import type { Core } from '../core';
import { HelmspaceError, invalid, notFound } from '../errors';
import { requireAdmin, type Principal } from '../principal';
import { randomToken } from '../util';
import { mimeOf } from '../file-kinds';

/** Profile photos of people and workspace logos. The app sends a small square it cropped itself; this is only a ceiling. */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const startsWith = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => Array.from(s, (ch) => ch.charCodeAt(0));

/** The types we keep, checked against the bytes themselves: a declared type alone proves nothing. */
const TYPES: Record<string, { ext: string; matches: (b: Uint8Array) => boolean }> = {
  'image/png': { ext: 'png', matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  'image/jpeg': { ext: 'jpg', matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  'image/webp': { ext: 'webp', matches: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8) },
};
const TYPE_OF_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** avatars/<userId or workspaceId>/<random>.<ext>. The URL path is the key, and the random part is what keeps it private. */
const KEY = /^avatars\/[\w-]{1,64}\/[\w-]{22,64}\.(png|jpg|webp)$/;

/** Where a stored photo is served, on the files origin. */
export function avatarUrl(filesUrl: string, key: string | null | undefined): string | null {
  return key ? `${filesUrl}/${key}` : null;
}

async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Whose picture: a person's photo or a workspace's logo. */
type Owner = { kind: 'user' | 'workspace'; id: string };

/** Points the owner at `next`, but only if their picture is still `prev` (another upload may have landed meanwhile). */
async function swap(core: Core, owner: Owner, prev: string | null, next: string | null): Promise<void> {
  const k = core.k;
  try {
    await core.db.batch(owner.kind === 'user'
      ? [
        sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ${owner.id} AND avatar_key IS ${prev})`.compile(k),
        k.updateTable('users').set({ avatar_key: next }).where('id', '=', owner.id).compile(),
      ]
      : [
        sql`INSERT INTO _guard (ok) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM workspaces WHERE id = ${owner.id} AND logo_key IS ${prev})`.compile(k),
        k.updateTable('workspaces').set({ logo_key: next }).where('id', '=', owner.id).compile(),
      ]);
  } catch (e) {
    if (core.db.classifyError(e).kind === 'guard') throw new HelmspaceError('conflict', `The ${owner.kind === 'user' ? 'photo' : 'logo'} changed meanwhile. Try again.`);
    throw e;
  }
}

async function currentKey(core: Core, owner: Owner): Promise<string | null> {
  if (owner.kind === 'user') {
    const row = await core.k.selectFrom('users').select('avatar_key').where('id', '=', owner.id).executeTakeFirst();
    if (!row) throw notFound('User');
    return row.avatar_key;
  }
  const row = await core.k.selectFrom('workspaces').select('logo_key').where('id', '=', owner.id).executeTakeFirst();
  if (!row) throw notFound('Workspace');
  return row.logo_key;
}

/** Stores a new picture and deletes the one it replaces. */
async function setPicture(core: Core, owner: Owner, body: ReadableStream<Uint8Array> | null, contentType: string | undefined, length: number | null): Promise<string> {
  const what = owner.kind === 'user' ? 'photo' : 'logo';
  const mime = mimeOf(contentType ?? '');
  const type = TYPES[mime];
  if (!type) throw invalid('Send a PNG, JPEG or WebP image');
  const tooLarge = () => new HelmspaceError('too_large', `A ${what} can be up to ${MAX_AVATAR_BYTES / 1024 / 1024} MB`);
  if (length !== null && length > MAX_AVATAR_BYTES) throw tooLarge();
  if (!body) throw invalid('Missing body');
  await core.rateLimit(`${what}:${owner.id}`, 30, 60 * 60_000, `Too many ${what} changes. Try again later.`);
  const bytes = await readCapped(body, MAX_AVATAR_BYTES);
  if (!bytes) throw tooLarge();
  if (!type.matches(bytes)) throw invalid('That file is not a PNG, JPEG or WebP image');
  const prev = await currentKey(core, owner);
  const key = `avatars/${owner.id}/${randomToken(16)}.${type.ext}`;
  await core.ports.userBlobs.put(key, bytes, { contentType: mime });
  try {
    await swap(core, owner, prev, key);
  } catch (e) {
    await core.ports.userBlobs.delete([key]);
    throw e;
  }
  if (prev) await core.ports.userBlobs.delete([prev]);
  return avatarUrl(core.ports.config.filesUrl, key)!;
}

async function removePicture(core: Core, owner: Owner): Promise<void> {
  const prev = await currentKey(core, owner);
  if (!prev) return;
  await swap(core, owner, prev, null);
  await core.ports.userBlobs.delete([prev]);
}

/** Stores a new profile photo and deletes the one it replaces. */
export async function setAvatar(core: Core, userId: string, body: ReadableStream<Uint8Array> | null, contentType: string | undefined, length: number | null): Promise<{ avatarUrl: string }> {
  return { avatarUrl: await setPicture(core, { kind: 'user', id: userId }, body, contentType, length) };
}

export async function removeAvatar(core: Core, userId: string): Promise<void> {
  await removePicture(core, { kind: 'user', id: userId });
}

/** The workspace's logo: in the sidebar, the workspace switcher and where people pick a workspace. Admins set it. */
export async function setWorkspaceLogo(core: Core, p: Principal, body: ReadableStream<Uint8Array> | null, contentType: string | undefined, length: number | null): Promise<{ logoUrl: string }> {
  requireAdmin(p);
  return { logoUrl: await setPicture(core, { kind: 'workspace', id: p.workspaceId }, body, contentType, length) };
}

export async function removeWorkspaceLogo(core: Core, p: Principal): Promise<void> {
  requireAdmin(p);
  await removePicture(core, { kind: 'workspace', id: p.workspaceId });
}

/**
 * Serves a photo by its key to anyone who has the URL. A new photo gets a new key, so the bytes behind a key never
 * change and can be cached for good. The headers keep the bytes an image even if someone opens the URL directly.
 */
export async function serveAvatar(core: Core, key: string): Promise<Response> {
  const m = KEY.exec(key);
  if (!m) throw notFound('Photo');
  const obj = await core.ports.userBlobs.get(key);
  if (!obj) throw notFound('Photo');
  return new Response(obj.body, {
    headers: {
      'Content-Type': TYPE_OF_EXT[m[1]!]!,
      'Content-Length': String(obj.size),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
