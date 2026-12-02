import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BASE, bootstrap, connectAgent, mcpClient, ok, runScheduled } from './helpers';

const MB = 1024 * 1024;
const CHUNK = 2 * MB;

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

function b64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function download(url: string): Promise<Uint8Array> {
  const u = new URL(url);
  const res = await SELF.fetch(`${BASE}${u.pathname}${u.search}`);
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
}

const chunkRows = async (uploadId: string) =>
  (await env.DB.prepare('SELECT COUNT(*) AS n FROM upload_chunks WHERE upload_id = ?').bind(uploadId).first<{ n: number }>())!.n;
const chunkObjects = async (uploadId: string) => (await env.FILES.list({ prefix: `uploads/${uploadId}/` })).objects.length;

/** An agent assigned to a task, with an MCP client. */
async function setup() {
  const { ws, owner } = await bootstrap();
  const agent = await connectAgent(ws, owner, 'Claude');
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Hero images', assigneeIds: [agent.actorId] } });
  return { ws, owner, agent, task, ...(await mcpClient(ws, agent.token)) };
}

describe('chunked uploads over MCP', () => {
  it('joins chunks sent out of order into a byte-exact file', async () => {
    const { ws, owner, task, mustTool } = await setup();
    const file = randomBytes(Math.floor(4.5 * MB));
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'hero-2400.png', contentType: 'image/png', size: file.length });
    expect(up.maxChunkBytes).toBe(CHUNK);
    expect(up.next).toContain('upload_chunk');

    const parts = [0, 1, 2].map((i) => file.subarray(i * CHUNK, (i + 1) * CHUNK));
    const first = await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 2, data: b64(parts[2]!) });
    expect(first).toMatchObject({ index: 2, size: parts[2]!.length, receivedChunks: 1, declaredSize: file.length });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(parts[0]!) });
    const last = await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: b64(parts[1]!) });
    expect(last).toMatchObject({ receivedChunks: 3, receivedBytes: file.length });
    expect(last.next).toContain('finalize_upload');

    const att = await mustTool('finalize_upload', { attachmentId: up.attachmentId });
    expect(att).toMatchObject({ id: up.attachmentId, filename: 'hero-2400.png', contentType: 'image/png', size: file.length });
    expect(sameBytes(await download(att.url), file)).toBe(true);
    // The temporary chunks are gone.
    expect(await chunkRows(up.attachmentId)).toBe(0);
    expect(await chunkObjects(up.attachmentId)).toBe(0);

    const detail = await ok(`/api/w/${ws}/tasks/${task.id}`, { token: owner });
    expect(detail.attachments.map((a: any) => a.filename)).toEqual(['hero-2400.png']);
    // Finalizing again returns the same attachment; the upload takes no more chunks.
    expect((await mustTool('finalize_upload', { attachmentId: up.attachmentId })).id).toBe(att.id);
  });

  it('links a chunked upload to a comment like the PUT route does', async () => {
    const { task, mustTool, tool } = await setup();
    const file = randomBytes(3000);
    const comment = await mustTool('add_comment', { taskId: task.id, body: 'Here is the export.' });
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'export.csv', contentType: 'text/csv', size: file.length });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(file.subarray(0, 1000)) });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: b64(file.subarray(1000)) });
    const att = await mustTool('finalize_upload', { attachmentId: up.attachmentId, commentId: comment.commentId });
    expect(att.commentId).toBe(comment.commentId);
    expect(sameBytes(await download(att.url), file)).toBe(true);
    const after = await tool('upload_chunk', { uploadId: up.attachmentId, index: 2, data: b64(randomBytes(10)) });
    expect(after.text).toContain('already finalized');
  });

  it('a missing chunk fails finalize with the index to send', async () => {
    const { task, mustTool, tool } = await setup();
    const file = randomBytes(30_000);
    const part = (i: number) => b64(file.subarray(i * 10_000, (i + 1) * 10_000));
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'deck.pdf', contentType: 'application/pdf', size: file.length });

    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: part(0) });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 2, data: part(2) });
    const gap = await tool('finalize_upload', { attachmentId: up.attachmentId });
    expect(gap.isError).toBe(true);
    expect(gap.text).toContain('Chunk 1 is missing');

    // A missing last chunk shows up as a short total.
    await env.DB.prepare('DELETE FROM upload_chunks WHERE upload_id = ? AND idx = 2').bind(up.attachmentId).run();
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: part(1) });
    const short = await tool('finalize_upload', { attachmentId: up.attachmentId });
    expect(short.isError).toBe(true);
    expect(short.text).toContain('add up to 20000 bytes, but the upload declared 30000');
    expect(short.text).toContain('next index 2');

    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 2, data: part(2) });
    // Stored bytes that went missing fail the join clearly, and the upload stays open.
    await env.FILES.delete(`uploads/${up.attachmentId}/chunk-1`);
    const lost = await tool('finalize_upload', { attachmentId: up.attachmentId });
    expect(lost.isError).toBe(true);
    expect(lost.text).toContain('Chunk 1 changed or went missing');
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: part(1) });
    const att = await mustTool('finalize_upload', { attachmentId: up.attachmentId });
    expect(sameBytes(await download(att.url), file)).toBe(true);
  });

  it('resending a chunk replaces it', async () => {
    const { task, mustTool } = await setup();
    const file = randomBytes(5000);
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'clip.bin', contentType: 'application/octet-stream', size: file.length });
    // A wrong first try, longer than the real chunk.
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(4000)) });
    const again = await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(file.subarray(0, 3000)) });
    expect(again).toMatchObject({ receivedChunks: 1, receivedBytes: 3000 });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: b64(file.subarray(3000)) });
    const att = await mustTool('finalize_upload', { attachmentId: up.attachmentId });
    expect(att.size).toBe(5000);
    expect(sameBytes(await download(att.url), file)).toBe(true);
  });

  it('enforces the chunk size, the declared size and the upload limit', async () => {
    const { task, mustTool, tool } = await setup();
    const big = await tool('request_upload', { taskId: task.id, filename: 'huge.mov', contentType: 'video/quicktime', size: 96 * MB });
    expect(big.text).toContain('too_large');

    const up = await mustTool('request_upload', { taskId: task.id, filename: 'a.bin', contentType: 'application/octet-stream', size: CHUNK + 100 });
    const tooBig = await tool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(CHUNK + 1)) });
    expect(tooBig.isError).toBe(true);
    expect(tooBig.text).toContain('too_large');

    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(CHUNK)) });
    const over = await tool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: b64(randomBytes(101)) });
    expect(over.isError).toBe(true);
    expect(over.text).toContain(`more than the ${CHUNK + 100} bytes declared`);
    // The refused chunk was not kept.
    expect(await chunkRows(up.attachmentId)).toBe(1);
    expect(await chunkObjects(up.attachmentId)).toBe(1);

    const badIndex = await tool('upload_chunk', { uploadId: up.attachmentId, index: 1000, data: b64(randomBytes(10)) });
    expect(badIndex.isError).toBe(true);
    const badData = await tool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: '%%%not base64%%%' });
    expect(badData.text).toContain('not valid base64');
  });

  it("another agent cannot send chunks to someone else's upload", async () => {
    const { ws, owner, task, mustTool } = await setup();
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'mine.png', contentType: 'image/png', size: 10 });
    const other = await connectAgent(ws, owner, 'Other', 'dots');
    const intruder = await mcpClient(ws, other.token);
    const write = await intruder.tool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(10)) });
    expect(write.isError).toBe(true);
    expect(write.text).toContain('forbidden');
    expect(await chunkRows(up.attachmentId)).toBe(0);
    expect(await chunkObjects(up.attachmentId)).toBe(0);
    // Unknown uploads read as not found.
    expect((await intruder.tool('upload_chunk', { uploadId: 'nope', index: 0, data: b64(randomBytes(10)) })).text).toContain('not_found');

    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(10)) });
    expect((await intruder.tool('finalize_upload', { attachmentId: up.attachmentId })).text).toContain('Only the uploader');
  });

  it('the cron removes the chunks of expired uploads', async () => {
    const { task, mustTool, tool } = await setup();
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'stale.zip', contentType: 'application/zip', size: 20_000 });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 0, data: b64(randomBytes(10_000)) });
    await mustTool('upload_chunk', { uploadId: up.attachmentId, index: 1, data: b64(randomBytes(5_000)) });
    // A live upload's chunks are left alone.
    await runScheduled();
    expect(await chunkRows(up.attachmentId)).toBe(2);
    expect(await chunkObjects(up.attachmentId)).toBe(2);

    await env.DB.prepare('UPDATE attachments SET upload_expires_at = 1 WHERE id = ?').bind(up.attachmentId).run();
    const late = await tool('upload_chunk', { uploadId: up.attachmentId, index: 2, data: b64(randomBytes(10)) });
    expect(late.text).toContain('expired');
    await runScheduled();
    expect(await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(up.attachmentId).first()).toBeNull();
    expect(await chunkRows(up.attachmentId)).toBe(0);
    expect(await chunkObjects(up.attachmentId)).toBe(0);
  });
});
