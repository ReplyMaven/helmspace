import { sql } from 'kysely';
import type { z } from 'zod';
import type { Core } from '../core';
import type { AttachmentsTable } from '@helmspace/db';
import { asNotFound, forbidden, HelmspaceError, invalid, notFound } from '../errors';
import { fileKind, mimeOf, TEXT_KINDS, type FileKind } from '../file-kinds';
import { requireScope, type Principal } from '../principal';
import { attachFileInput, attachFromUrlInput, finalizeUploadInput, getAttachmentInput, requestUploadInput, uploadChunkInput } from '../schemas';
import { base64ToBytes, opKey, uuid7 } from '../util';
import { guardedFetch } from './safe-fetch';
import { actorMap, attachmentView, type AttachmentView } from './views';

const DEFAULT_INLINE = 5 * 1024 * 1024;
const DEFAULT_UPLOAD = 95 * 1024 * 1024;
const URL_TTL_MS = 60 * 60 * 1000;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * Content-Security-Policy per way a file is served (fileKind decides; downloads are 'download'). The app's file viewer
 * frames PDFs, HTML and text, so those allow the app as an ancestor; nothing else may be framed.
 * HTML runs its own scripts in an opaque origin (`sandbox allow-scripts`, without allow-same-origin), framed or opened
 * in its own tab, and may load scripts, styles, images and fonts over https so self-contained pages render.
 * PDFs are not sandboxed: browsers' PDF viewers refuse to run in a sandbox, and the viewer does not run page script.
 */
function fileCsp(kind: FileKind, appOrigin: string): string {
  const framed = `frame-ancestors 'self' ${appOrigin}`;
  if (kind === 'pdf') return `default-src 'none'; ${framed}`;
  if (kind === 'html') {
    return "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: blob:; style-src 'unsafe-inline' https:; "
      + `img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; form-action 'none'; base-uri 'none'; ${framed}`;
  }
  if (TEXT_KINDS.has(kind)) return `default-src 'none'; style-src 'unsafe-inline'; ${framed}; sandbox`;
  return "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox";
}

const sign = (core: Core, purpose: string, id: string, exp: number) => core.sign(`${purpose}:${id}:${exp}`);

async function verifySignature(core: Core, purpose: 'file' | 'upload', id: string, exp: string | null, sig: string | null): Promise<void> {
  const expMs = Number(exp);
  if (!exp || !sig || !Number.isFinite(expMs) || expMs < core.now()) throw new HelmspaceError('unauthorized', 'Link expired');
  if (!(await core.verify(`${purpose}:${id}:${expMs}`, sig))) throw new HelmspaceError('unauthorized', 'Bad signature');
}

/** Short-lived signed URL on the files origin. Expiry is rounded up to the hour so URLs stay cacheable. */
export async function signedFileUrl(core: Core, attachmentId: string): Promise<string> {
  const exp = Math.ceil((core.now() + URL_TTL_MS) / URL_TTL_MS) * URL_TTL_MS;
  return `${core.ports.config.filesUrl}/files/${attachmentId}?exp=${exp}&sig=${await sign(core, 'file', attachmentId, exp)}`;
}

/** Display name for a file: no control or bidi-override characters (they can disguise "invoice\u202Efdp.exe" as a PDF). */
function cleanFilename(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[\\/]/g, '_').trim();
  return clean.slice(0, 255) || 'file';
}

/** Files fetched from a URL are held in memory; bigger files go through request_upload. */
const MAX_URL_FETCH = 25 * 1024 * 1024;

/** The file name as the last part of a storage key. "." and ".." (or only dots and spaces) are path steps there, not names. */
function safeName(name: string): string {
  const safe = name.replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  return /^[. ]*$/.test(safe) ? 'file' : safe;
}

/** PDFs up to this size get a page count. Counting part of a bigger file would give a wrong number. */
const PDF_SCAN_BYTES = 4 * 1024 * 1024;

/** Cheap metadata we can read from the bytes; the client fills in the rest when it renders. */
function sniffMeta(bytes: Uint8Array, contentType: string): Record<string, unknown> {
  if (contentType !== 'application/pdf' || bytes.byteLength > PDF_SCAN_BYTES) return {};
  const pages = new TextDecoder('latin1').decode(bytes).match(/\/Type\s*\/Page(?![a-z])/g)?.length;
  return pages ? { pages } : {};
}

/** RFC 5987 value for filename*: encodeURIComponent leaves ' ( ) * as they are, which the RFC does not allow. */
const rfc5987 = (s: string) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** An upload may come in slightly over the size it declared (5% plus 1 KB), never over the server limit. */
const uploadCap = (core: Core, declared: number | null) => Math.min(core.ports.config.maxUploadBytes ?? DEFAULT_UPLOAD, (declared ?? 0) * 1.05 + 1024);

/** An attachment in the caller's workspace whose task they can see. Not found also for a private project they are not in. */
async function visibleAttachment(core: Core, p: Principal, attachmentId: string) {
  const a = await core.k.selectFrom('attachments').selectAll().where('id', '=', attachmentId).where('workspace_id', '=', p.workspaceId).executeTakeFirst();
  if (!a) throw notFound('Attachment');
  await asNotFound(core.task(p, a.task_id), 'Attachment');
  return a;
}

async function assertCommentOnTask(core: Core, commentId: string | undefined, taskId: string, p: Principal) {
  if (!commentId) return;
  const c = await core.k.selectFrom('comments').select(['task_id', 'actor_id']).where('id', '=', commentId).executeTakeFirst();
  if (!c || c.task_id !== taskId) throw invalid('Comment is not on this task');
  if (c.actor_id !== p.actorId) throw invalid('You can only attach files to your own comments');
}

async function view(core: Core, p: Principal, attachmentId: string): Promise<AttachmentView> {
  const a = await core.k.selectFrom('attachments').selectAll().where('id', '=', attachmentId).executeTakeFirstOrThrow();
  return attachmentView(a, await actorMap(core, p.workspaceId), await signedFileUrl(core, a.id));
}

async function storeReady(
  core: Core, p: Principal, taskId: string, opts: { filename: string; contentType: string; bytes: Uint8Array; commentId?: string; idempotencyKey?: string },
): Promise<string> {
  const now = core.now();
  const id = uuid7(now);
  opts = { ...opts, filename: cleanFilename(opts.filename) };
  const key = `${p.workspaceId}/${taskId}/${id}/${safeName(opts.filename)}`;
  await core.ports.blobs.put(key, opts.bytes, { contentType: opts.contentType });
  const b = core.batch(p);
  b.add(core.k.insertInto('attachments').values({
    id, workspace_id: p.workspaceId, task_id: taskId, comment_id: opts.commentId ?? null, actor_id: p.actorId, blob_key: key,
    filename: opts.filename, content_type: opts.contentType, size: opts.bytes.byteLength, meta: JSON.stringify(sniffMeta(opts.bytes, opts.contentType)),
    status: 'ready', upload_expires_at: null, created_at: now, deleted_at: null,
  }));
  b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', taskId));
  b.event('attached', taskId, { attachmentId: id, filename: opts.filename, commentId: opts.commentId ?? null });
  b.idempotent(opts.idempotencyKey, { attachmentId: id });
  try {
    await b.commit();
  } catch (e) {
    core.defer(core.ports.blobs.delete([key]));
    throw e;
  }
  return id;
}

export async function attachFile(core: Core, p: Principal, raw: z.input<typeof attachFileInput>): Promise<AttachmentView> {
  const input = attachFileInput.parse(raw);
  requireScope(p, 'files:write');
  const key = opKey('attach_file', input.idempotencyKey);
  const { attachmentId } = await core.idempotent(p, key, async () => {
    const task = await core.task(p, input.taskId);
    await assertCommentOnTask(core, input.commentId, task.id, p);
    await core.checkQuota(p);
    let bytes: Uint8Array;
    try {
      bytes = base64ToBytes(input.contentBase64);
    } catch {
      throw invalid('contentBase64 is not valid base64');
    }
    const max = core.ports.config.maxInlineBytes ?? DEFAULT_INLINE;
    if (bytes.byteLength > max) throw new HelmspaceError('too_large', `Inline files are limited to ${max} bytes. Use request_upload or attach_from_url.`);
    return { attachmentId: await storeReady(core, p, task.id, { filename: input.filename, contentType: input.contentType, bytes, commentId: input.commentId, idempotencyKey: key }) };
  });
  return view(core, p, attachmentId);
}

export async function attachFromUrl(core: Core, p: Principal, raw: z.input<typeof attachFromUrlInput>): Promise<AttachmentView> {
  const input = attachFromUrlInput.parse(raw);
  requireScope(p, 'files:write');
  const key = opKey('attach_from_url', input.idempotencyKey);
  const { attachmentId } = await core.idempotent(p, key, async () => {
    const task = await core.task(p, input.taskId);
    await assertCommentOnTask(core, input.commentId, task.id, p);
    await core.checkQuota(p);
    const { bytes, contentType, finalUrl } = await guardedFetch(core, input.url, Math.min(core.ports.config.maxUploadBytes ?? DEFAULT_UPLOAD, MAX_URL_FETCH));
    const last = finalUrl.pathname.split('/').pop() || 'file';
    let filename = input.filename ?? last;
    if (!input.filename) {
      try {
        filename = decodeURIComponent(last);
      } catch {
        // Malformed percent-encoding: keep the raw name.
      }
    }
    return { attachmentId: await storeReady(core, p, task.id, { filename, contentType, bytes, commentId: input.commentId, idempotencyKey: key }) };
  });
  return view(core, p, attachmentId);
}

/** upload_chunk: each chunk at most this many bytes decoded (about 2.7 MB of base64); indexes 0-999. */
const CHUNK_MAX = 2 * 1024 * 1024;
const chunkKey = (uploadId: string, idx: number) => `uploads/${uploadId}/chunk-${idx}`;

export async function requestUpload(core: Core, p: Principal, raw: z.input<typeof requestUploadInput>) {
  const input = requestUploadInput.parse(raw);
  requireScope(p, 'files:write');
  const task = await core.task(p, input.taskId);
  const max = core.ports.config.maxUploadBytes ?? DEFAULT_UPLOAD;
  if (input.size > max) throw new HelmspaceError('too_large', `Uploads are limited to ${max} bytes`);
  await core.checkQuota(p);
  // Each upload URL reserves space for a day; cap how many one actor can hold open.
  const open = await core.k.selectFrom('attachments').select((eb) => eb.fn.countAll<number>().as('n')).where('actor_id', '=', p.actorId).where('status', '=', 'pending').executeTakeFirst();
  if (Number(open?.n ?? 0) >= 20) throw new HelmspaceError('rate_limited', 'Too many unfinished uploads. Finish or wait for earlier ones first.');
  const now = core.now();
  const id = uuid7(now);
  const expiresAt = now + UPLOAD_TTL_MS;
  const filename = cleanFilename(input.filename);
  await core.batch(p).add(core.k.insertInto('attachments').values({
    id, workspace_id: p.workspaceId, task_id: task.id, comment_id: null, actor_id: p.actorId,
    blob_key: `${p.workspaceId}/${task.id}/${id}/${safeName(filename)}`, filename, content_type: input.contentType,
    size: input.size, meta: '{}', status: 'pending', upload_expires_at: expiresAt, created_at: now, deleted_at: null,
  })).commit();
  const sig = await sign(core, 'upload', id, expiresAt);
  return {
    attachmentId: id,
    uploadUrl: `${core.ports.config.publicUrl}/uploads/${id}?exp=${expiresAt}&sig=${sig}`,
    method: 'PUT' as const,
    headers: { 'Content-Type': input.contentType },
    expiresAt,
    maxChunkBytes: CHUNK_MAX,
    next: 'Send the bytes: PUT them to uploadUrl if you can reach it, or else send them in base64 chunks with upload_chunk (uploadId = attachmentId, index 0, 1, 2...). Then call finalize_upload with attachmentId.',
  };
}

/** Handles the PUT to an upload URL. */
export async function receiveUpload(core: Core, attachmentId: string, exp: string | null, sig: string | null, body: ReadableStream | null, length: number | null): Promise<void> {
  await verifySignature(core, 'upload', attachmentId, exp, sig);
  const a = await core.k.selectFrom('attachments').selectAll().where('id', '=', attachmentId).executeTakeFirst();
  if (!a || a.status !== 'pending') throw notFound('Upload');
  if (!body) throw invalid('Missing body');
  if (length === null || !Number.isFinite(length)) throw invalid('Content-Length is required');
  if (length > uploadCap(core, a.size)) throw new HelmspaceError('too_large', 'Upload is larger than declared');
  await core.ports.blobs.put(a.blob_key, body, { contentType: a.content_type, length });
}

/**
 * Stores one base64 chunk of an upload, for agents whose network cannot reach the upload URL (their MCP calls still
 * get through). Resending an index replaces it; finalize_upload joins the chunks in order.
 */
export async function uploadChunk(core: Core, p: Principal, raw: z.input<typeof uploadChunkInput>) {
  const input = uploadChunkInput.parse(raw);
  requireScope(p, 'files:write');
  const a = await visibleAttachment(core, p, input.uploadId);
  if (a.actor_id !== p.actorId) throw forbidden('Only the uploader can send chunks for this upload');
  if (a.status !== 'pending') throw invalid('This upload is already finalized.');
  const now = core.now();
  if ((a.upload_expires_at ?? 0) < now) throw invalid('This upload expired. Start a new one with request_upload.');
  await core.checkQuota(p);
  const tooBig = () => new HelmspaceError('too_large', `Chunks are limited to ${CHUNK_MAX} bytes decoded. Send smaller chunks.`);
  // Refuse an oversized chunk before decoding it (base64 is 4 characters per 3 bytes; some slack for whitespace).
  if (input.data.length > (CHUNK_MAX / 3) * 4 + 4096) throw tooBig();
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(input.data);
  } catch {
    throw invalid('data is not valid base64');
  }
  if (bytes.byteLength > CHUNK_MAX) throw tooBig();
  if (!bytes.byteLength) throw invalid('Empty chunk');
  const declared = Math.min(a.size ?? Infinity, core.ports.config.maxUploadBytes ?? DEFAULT_UPLOAD);
  const others = await core.k.selectFrom('upload_chunks').select((eb) => eb.fn.sum<number>('size').as('bytes')).where('upload_id', '=', a.id).where('idx', '!=', input.index).executeTakeFirst();
  if (Number(others?.bytes ?? 0) + bytes.byteLength > declared) {
    throw new HelmspaceError('too_large', `The chunks would add up to more than the ${declared} bytes declared in request_upload.`);
  }
  const key = chunkKey(a.id, input.index);
  await core.ports.blobs.put(key, bytes, { contentType: 'application/octet-stream' });
  const b = core.batch(p);
  // The upload must still be open (a finalize or the cron may have closed it), and parallel chunks must stay within its size.
  b.guard(sql`EXISTS (SELECT 1 FROM attachments WHERE id = ${a.id} AND status = 'pending' AND upload_expires_at >= ${now})`);
  b.add(core.k.insertInto('upload_chunks').values({ upload_id: a.id, idx: input.index, size: bytes.byteLength, created_at: now })
    .onConflict((oc) => oc.columns(['upload_id', 'idx']).doUpdateSet({ size: bytes.byteLength, created_at: now })));
  b.guard(sql`(SELECT COALESCE(SUM(size), 0) FROM upload_chunks WHERE upload_id = ${a.id}) <= ${declared}`);
  try {
    await b.commit();
  } catch (e) {
    // The stored bytes may no longer match the row: drop both, so this index reads as missing and is sent again.
    await core.db.batch([core.k.deleteFrom('upload_chunks').where('upload_id', '=', a.id).where('idx', '=', input.index).compile()]).catch(() => {});
    await core.ports.blobs.delete([key]).catch(() => {});
    if (e instanceof HelmspaceError && e.code === 'conflict') {
      throw new HelmspaceError('conflict', 'While this chunk was saved, the upload was finalized or expired, or other chunks filled its declared size. Send it again if the upload is still open.');
    }
    throw e;
  }
  const got = await core.k.selectFrom('upload_chunks').select((eb) => [eb.fn.countAll<number>().as('chunks'), eb.fn.sum<number>('size').as('bytes')]).where('upload_id', '=', a.id).executeTakeFirst();
  const receivedBytes = Number(got?.bytes ?? 0);
  return {
    uploadId: a.id, index: input.index, size: bytes.byteLength, receivedChunks: Number(got?.chunks ?? 0), receivedBytes, declaredSize: a.size,
    next: receivedBytes === a.size ? 'All declared bytes are in. Call finalize_upload with this attachmentId.' : 'Send the next chunk; call finalize_upload once all are in.',
  };
}

/** Joins an upload's chunks, in index order, into its file, streaming (never the whole file in memory). Returns its size. */
async function joinChunks(core: Core, a: Pick<AttachmentsTable, 'id' | 'blob_key' | 'content_type' | 'size'>, chunks: { idx: number; size: number }[]): Promise<number> {
  const gap = chunks.findIndex((c, i) => c.idx !== i);
  if (gap !== -1) throw invalid(`Chunk ${gap} is missing. Send it with upload_chunk, then call finalize_upload again.`);
  const total = chunks.reduce((n, c) => n + c.size, 0);
  if (a.size !== null && total !== a.size) {
    throw invalid(`Chunks 0-${chunks.length - 1} add up to ${total} bytes, but the upload declared ${a.size}. Send the rest with upload_chunk (next index ${chunks.length}), then call finalize_upload again.`);
  }
  // Every stored chunk must be there at its recorded size before the join starts, so a lost one fails cleanly
  // instead of breaking the write halfway. The check during the join covers a chunk that changes meanwhile.
  const lost = (idx: number) => invalid(`Chunk ${idx} changed or went missing. Send it again with upload_chunk, then call finalize_upload again.`);
  for (let i = 0; i < chunks.length; i += 20) {
    const heads = await Promise.all(chunks.slice(i, i + 20).map(async (c) => ({ c, head: await core.ports.blobs.head(chunkKey(a.id, c.idx)) })));
    const bad = heads.find(({ c, head }) => !head || head.size !== c.size);
    if (bad) throw lost(bad.c.idx);
  }
  const failure: { error?: HelmspaceError } = {};
  let next = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          const c = chunks[next++];
          if (!c) return controller.close();
          const obj = await core.ports.blobs.get(chunkKey(a.id, c.idx));
          if (!obj || obj.size !== c.size) throw (failure.error = lost(c.idx));
          reader = (obj.body as ReadableStream<Uint8Array>).getReader();
        }
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        reader = null;
      }
    },
    async cancel(reason) {
      await reader?.cancel(reason);
    },
  });
  try {
    await core.ports.blobs.put(a.blob_key, body, { contentType: a.content_type, length: total });
  } catch (e) {
    throw failure.error ?? e;
  }
  return total;
}

/** Deletes the chunks of uploads that are no longer pending (finalized or gone), so no new chunks can arrive meanwhile. */
async function dropChunks(core: Core, uploadIds: string[]): Promise<void> {
  if (!uploadIds.length) return;
  const rows = await core.k.selectFrom('upload_chunks').select(['upload_id', 'idx']).where('upload_id', 'in', uploadIds).execute();
  await core.ports.blobs.delete(rows.map((r) => chunkKey(r.upload_id, r.idx)));
  await core.db.batch([core.k.deleteFrom('upload_chunks').where('upload_id', 'in', uploadIds).compile()]);
}

export async function finalizeUpload(core: Core, p: Principal, raw: z.input<typeof finalizeUploadInput>): Promise<AttachmentView> {
  const input = finalizeUploadInput.parse(raw);
  requireScope(p, 'files:write');
  const a = await visibleAttachment(core, p, input.attachmentId);
  if (a.status === 'ready') return view(core, p, a.id);
  if (a.actor_id !== p.actorId) throw invalid('Only the uploader can finalize');
  const now = core.now();
  if ((a.upload_expires_at ?? 0) < now) throw invalid('This upload expired. Request a new upload URL.');
  await core.checkQuota(p);
  const chunks = await core.k.selectFrom('upload_chunks').select(['idx', 'size']).where('upload_id', '=', a.id).orderBy('idx').execute();
  let head: { size: number } | null;
  if (chunks.length) {
    // Sent with upload_chunk. Check the comment before the join, the slow part.
    await assertCommentOnTask(core, input.commentId, a.task_id, p);
    head = { size: await joinChunks(core, a, chunks) };
  } else head = await core.ports.blobs.head(a.blob_key);
  if (!head) throw invalid('Nothing was uploaded yet. PUT the bytes to the upload URL, or send them with upload_chunk, first.');
  if (head.size > uploadCap(core, a.size)) {
    await core.ports.blobs.delete([a.blob_key]);
    throw new HelmspaceError('too_large', 'Upload is larger than declared');
  }
  if (!chunks.length) await assertCommentOnTask(core, input.commentId, a.task_id, p);
  const b = core.batch(p);
  // Only one finalize wins (and the cron cannot have removed it meanwhile).
  b.guard(sql`EXISTS (SELECT 1 FROM attachments WHERE id = ${a.id} AND status = 'pending')`);
  b.add(core.k.updateTable('attachments').set({ status: 'ready', size: head.size, upload_expires_at: null, comment_id: input.commentId ?? null }).where('id', '=', a.id).where('status', '=', 'pending'));
  b.add(core.k.updateTable('tasks').set({ updated_at: now }).where('id', '=', a.task_id));
  b.event('attached', a.task_id, { attachmentId: a.id, filename: a.filename, commentId: input.commentId ?? null });
  try {
    await b.commit();
  } catch (e) {
    // Lost to a concurrent finalize: that one recorded it.
    if (!(e instanceof HelmspaceError && e.code === 'conflict')) throw e;
  }
  // The upload is closed now, so no chunk can land meanwhile. The cron sweeps whatever a failure here leaves.
  if (chunks.length) await dropChunks(core, [a.id]).catch((e) => console.error('drop upload chunks', e));
  return view(core, p, a.id);
}

export async function getAttachment(core: Core, p: Principal, raw: z.input<typeof getAttachmentInput>): Promise<AttachmentView & { text?: string }> {
  const input = getAttachmentInput.parse(raw);
  requireScope(p, 'tasks:read');
  const a = await visibleAttachment(core, p, input.attachmentId);
  if (a.status !== 'ready' || a.deleted_at) throw notFound('Attachment');
  const v = await view(core, p, a.id);
  const isText = /^(text\/|application\/(json|xml|x-yaml|yaml))/.test(a.content_type) || /\.(md|txt|csv|json|ya?ml)$/i.test(a.filename);
  if (isText && (a.size ?? 0) <= 256 * 1024) {
    const obj = await core.ports.blobs.get(a.blob_key);
    if (obj) return { ...v, text: await new Response(obj.body).text() };
  }
  return v;
}

/**
 * Serves a file on the files origin with headers that keep user content from running as the app (see fileCsp).
 * `download` forces a download. Text of any kind (markdown, CSV, JSON, code) is served as UTF-8 plain text.
 * PDFs should live on a separate files origin.
 */
export async function serveFile(core: Core, attachmentId: string, exp: string | null, sig: string | null, rangeHeader: string | null, download = false, fetchDest: string | null = null): Promise<Response> {
  await verifySignature(core, 'file', attachmentId, exp, sig);
  const a = await core.k.selectFrom('attachments').selectAll().where('id', '=', attachmentId).executeTakeFirst();
  if (!a || a.status !== 'ready' || a.deleted_at) throw notFound('File');
  const shown = download ? 'download' : fileKind(a.content_type, a.filename);
  // HTML renders only inside the app's viewer frame. Opened as a page of its own it would sit at this site's address,
  // where a look-alike sign-in page could fool people, so anywhere else it is served as its source text.
  const kind: FileKind = shown === 'html' && fetchDest !== 'iframe' ? 'text' : shown;
  const inline = kind !== 'download';
  const charset = /;\s*charset=([\w-]+)/i.exec(a.content_type)?.[1] ?? 'utf-8';
  const type = TEXT_KINDS.has(kind) ? `text/plain; charset=${charset}`
    : kind === 'html' ? `text/html; charset=${charset}`
    : inline ? mimeOf(a.content_type) : 'application/octet-stream';
  const headers = new Headers({
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': fileCsp(kind, new URL(core.ports.config.publicUrl).origin),
    'Cross-Origin-Resource-Policy': 'cross-origin',
    // The app reads files (PDF pages, text) with fetch; the signed URL is the credential, never a cookie.
    'Access-Control-Allow-Origin': new URL(core.ports.config.publicUrl).origin,
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${rfc5987(cleanFilename(a.filename))}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'Referrer-Policy': 'no-referrer',
  });
  if (shown === 'html') {
    // The same URL is live HTML in the viewer's frame and source text anywhere else. A cached copy must never cross
    // over, or the framed page could later open top-level at this address.
    headers.set('Cache-Control', 'private, no-store');
    headers.set('Vary', 'Sec-Fetch-Dest');
  }
  const m = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && (m[1] || m[2])) {
    const head = await core.ports.blobs.head(a.blob_key);
    if (!head) throw notFound('File');
    const size = head.size;
    // "bytes=-500" is the last 500 bytes.
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || end < start) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    const obj = await core.ports.blobs.get(a.blob_key, { offset: start, length: end - start + 1 });
    if (!obj) throw notFound('File');
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(obj.body, { status: 206, headers });
  }
  const obj = await core.ports.blobs.get(a.blob_key);
  if (!obj) throw notFound('File');
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}

/** Cron chore: drop uploads that were never finished, and their chunks. */
export async function expirePendingUploads(core: Core): Promise<number> {
  const now = core.now();
  const rows = await core.k.selectFrom('attachments').select(['id', 'blob_key']).where('status', '=', 'pending').where('upload_expires_at', '<', now).limit(90).execute();
  let expired = 0;
  if (rows.length) {
    // Delete the rows first, and only ones still pending: a finalize that landed meanwhile keeps its file.
    await core.db.batch([core.k.deleteFrom('attachments').where('id', 'in', rows.map((r) => r.id)).where('status', '=', 'pending').compile()]);
    const remaining = await core.k.selectFrom('attachments').select('id').where('id', 'in', rows.map((r) => r.id)).execute();
    const kept = new Set(remaining.map((r) => r.id));
    await core.ports.blobs.delete(rows.filter((r) => !kept.has(r.id)).map((r) => r.blob_key));
    expired = rows.length - kept.size;
  }
  // Chunks whose upload is no longer pending: it expired just now, or a finalize could not clean up after itself.
  const stale = await core.k.selectFrom('upload_chunks').select('upload_id').distinct()
    .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM attachments WHERE attachments.id = upload_chunks.upload_id AND attachments.status = 'pending')`)
    .limit(20).execute();
  await dropChunks(core, stale.map((r) => r.upload_id));
  return expired;
}

/** The bytes of an image or PDF, for MCP clients that can show them to the model. Null when too large or another type. */
export async function attachmentContent(core: Core, p: Principal, attachmentId: string, maxBytes = 4 * 1024 * 1024): Promise<{ base64: string; contentType: string } | null> {
  requireScope(p, 'tasks:read');
  const a = await visibleAttachment(core, p, attachmentId);
  if (a.status !== 'ready' || a.deleted_at) return null;
  if (!/^(image\/(png|jpeg|gif|webp)|application\/pdf)$/.test(a.content_type) || (a.size ?? Infinity) > maxBytes) return null;
  const obj = await core.ports.blobs.get(a.blob_key);
  if (!obj) return null;
  const bytes = new Uint8Array(await new Response(obj.body).arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(bin), contentType: a.content_type };
}
