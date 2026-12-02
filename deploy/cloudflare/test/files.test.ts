import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { bootstrap, connectAgent, mcpClient, ok } from './helpers';

const b64 = (s: string) => btoa(s);

describe('files', () => {
  it('agent attaches a file inline and posts it in a comment', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Carousel', assigneeIds: [agent.actorId] } });
    const { mustTool, tool } = await mcpClient(ws, agent.token);

    const pdf = '%PDF-1.4\n1 0 obj << /Type /Page >>\n2 0 obj << /Type /Page >>\n3 0 obj << /Type /Pages >>\n%%EOF';
    const att = await mustTool('attach_file', { taskId: task.id, filename: 'ops-leads-carousel.pdf', contentType: 'application/pdf', contentBase64: b64(pdf) });
    expect(att.meta.pages).toBe(2);
    await mustTool('request_review', { taskId: task.id, message: 'Ready for review', attachmentIds: [att.id] });

    const thread = await ok(`/api/w/${ws}/tasks/${task.id}/activity`, { token: owner });
    const review = thread.items.find((i: any) => i.type === 'review_requested');
    expect(review.comment.attachments[0].filename).toBe('ops-leads-carousel.pdf');

    // The signed URL serves the bytes with safe headers and supports ranges.
    const url = new URL(review.comment.attachments[0].url);
    const full = await SELF.fetch(`https://helmspace.test${url.pathname}${url.search}`);
    expect(full.status).toBe(200);
    expect(full.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(full.headers.get('Content-Disposition')).toContain('inline');
    expect(await full.text()).toBe(pdf);
    const part = await SELF.fetch(`https://helmspace.test${url.pathname}${url.search}`, { headers: { Range: 'bytes=0-3' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('%PDF');
    // Tampered signature is refused.
    expect((await SELF.fetch(`https://helmspace.test${url.pathname}?exp=${url.searchParams.get('exp')}&sig=bad`)).status).toBe(401);

    // Text attachments can be read back by agents.
    const md = await mustTool('attach_file', { taskId: task.id, filename: 'caption.md', contentType: 'text/markdown', contentBase64: b64('We interviewed 40 ops leads.') });
    expect((await mustTool('get_attachment', { attachmentId: md.id })).text).toBe('We interviewed 40 ops leads.');

    const tooBig = await tool('attach_file', { taskId: task.id, filename: 'big.bin', contentType: 'application/octet-stream', contentBase64: b64('x'.repeat(Math.floor(5.3 * 1024 * 1024))) });
    expect(tooBig.text).toContain('too_large');
  });

  it('large files go through request_upload, PUT and finalize_upload', async () => {
    const { ws, owner } = await bootstrap();
    const agent = await connectAgent(ws, owner, 'Claude');
    const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Teaser video', assigneeIds: [agent.actorId] } });
    const { mustTool, tool } = await mcpClient(ws, agent.token);
    const up = await mustTool('request_upload', { taskId: task.id, filename: 'teaser.mp4', contentType: 'video/mp4', size: 11 });
    const early = await tool('finalize_upload', { attachmentId: up.attachmentId });
    expect(early.text).toContain('Nothing was uploaded');
    const u = new URL(up.uploadUrl);
    const put = await SELF.fetch(`https://helmspace.test${u.pathname}${u.search}`, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body: 'hello video' });
    expect(put.status).toBe(200);
    const att = await mustTool('finalize_upload', { attachmentId: up.attachmentId });
    expect(att.size).toBe(11);
    const detail = await ok(`/api/w/${ws}/tasks/${task.id}`, { token: owner });
    expect(detail.attachments.map((a: any) => a.filename)).toEqual(['teaser.mp4']);
  });
});
