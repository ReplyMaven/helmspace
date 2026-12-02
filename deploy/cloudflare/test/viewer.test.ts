import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { BASE, bootstrap, ok, upload } from './helpers';

const APP_ANCESTORS = "frame-ancestors 'self' https://helmspace.test";

/** Uploads a file through the app and fetches its signed URL (with `extra` query, like download=1). */
async function served(filename: string, contentType: string, content: string, extra = '', headers: Record<string, string> = {}) {
  const { ws, owner } = await bootstrap();
  const task = await ok(`/api/w/${ws}/tasks`, { token: owner, body: { title: 'Files' } });
  const up = await upload(ws, owner, task.id, filename, contentType, content);
  const u = new URL(up.url);
  const res = await SELF.fetch(`${BASE}${u.pathname}${u.search}${extra}`, { headers });
  expect(res.status).toBe(200);
  const csp = res.headers.get('Content-Security-Policy') ?? '';
  return { res, csp, body: new TextDecoder().decode(await res.arrayBuffer()) };
}

describe('file viewer headers', () => {
  it.each([
    ['notes.md', 'text/markdown'],
    // A file that did not say its type is read by its extension.
    ['caption.md', 'application/octet-stream'],
  ])('%s (%s) is inline UTF-8 text the viewer can frame', async (name, type) => {
    const { res, csp, body } = await served(name, type, '# Héllo, “world”');
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toMatch(/^inline;/);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(csp).toMatch(/; sandbox$/);
    expect(csp).toContain(APP_ANCESTORS);
    expect(body).toBe('# Héllo, “world”');
  });

  const PAGE = '<!doctype html><script>document.title="x"</script><p>Graphic</p>';

  it('runs HTML in the viewer frame, in an opaque-origin sandbox', async () => {
    const { res, csp, body } = await served('graphic.html', 'text/html', PAGE, '', { 'Sec-Fetch-Dest': 'iframe' });
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(csp).toMatch(/^sandbox allow-scripts;/);
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).not.toContain('allow-top-navigation');
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain(APP_ANCESTORS);
    expect(body).toBe(PAGE);
  });

  it.each([['document'], [null]])('serves HTML as its source when opened as a page (Sec-Fetch-Dest %s)', async (dest) => {
    const { res, csp, body } = await served('graphic.html', 'text/html', PAGE, '', dest ? { 'Sec-Fetch-Dest': dest } : {});
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(csp).not.toContain('allow-scripts');
    expect(csp).toMatch(/; sandbox$/);
    expect(body).toBe(PAGE);
  });

  it('an HTML-named file that said text/plain stays text', async () => {
    const { res, csp } = await served('page.html', 'text/plain', '<script>alert(1)</script>', '', { 'Sec-Fetch-Dest': 'iframe' });
    expect(res.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(csp).not.toContain('allow-scripts');
  });

  it('serves PDFs unsandboxed, frameable by the app only', async () => {
    const { res, csp } = await served('deck.pdf', 'application/pdf', '%PDF-1.4\n%%EOF');
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toMatch(/^inline;/);
    expect(csp).toBe(`default-src 'none'; ${APP_ANCESTORS}`);
  });

  it.each([
    ['photo.png', 'image/png'],
    ['icon.svg', 'image/svg+xml'],
    ['clip.mp4', 'video/mp4'],
  ])('%s is inline but never framed', async (name, type) => {
    const { res, csp } = await served(name, type, 'bytes');
    expect(res.headers.get('Content-Type')).toBe(type);
    expect(res.headers.get('Content-Disposition')).toMatch(/^inline;/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/; sandbox$/);
  });

  it.each([
    ['q4-review.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['tool.exe', 'application/octet-stream'],
    ['image.svgz', 'application/octet-stream'],
  ])('%s is a download', async (name, type) => {
    const { res, csp } = await served(name, type, 'bytes');
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment;/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/; sandbox$/);
  });

  it.each([
    ['graphic.html', 'text/html'],
    ['notes.md', 'text/markdown'],
    ['deck.pdf', 'application/pdf'],
  ])('download=1 still forces %s to download', async (name, type) => {
    const { res, csp } = await served(name, type, 'x', '&download=1');
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment;/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('allow-scripts');
  });
});
