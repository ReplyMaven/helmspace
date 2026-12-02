import { readFileSync, statSync, createReadStream } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { MiddlewareHandler } from 'hono';
import { absoluteOgImage } from '@helmspace/server';

/** Paths the server answers itself; everything else is the web app (the Worker's run_worker_first list). */
const SERVER_PATHS = ['/api', '/oauth', '/.well-known', '/mcp', '/files', '/uploads', '/avatars', '/robots.txt', '/sitemap.xml'];
export const isServerPath = (path: string) => SERVER_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json', '.wasm': 'application/wasm',
};

interface HeaderRule { pattern: string; headers: [string, string][] }

/** Reads the web app's _headers file (Cloudflare's format), so both runtimes send the same security headers. */
export function readHeaderRules(webDir: string): HeaderRule[] {
  let text: string;
  try {
    text = readFileSync(join(webDir, '_headers'), 'utf8');
  } catch {
    return [];
  }
  const rules: HeaderRule[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ pattern: line.trim(), headers: [] });
    else {
      const i = line.indexOf(':');
      if (i > 0 && rules.length) rules.at(-1)!.headers.push([line.slice(0, i).trim(), line.slice(i + 1).trim()]);
    }
  }
  return rules;
}

const matches = (pattern: string, path: string) => (pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern);

/**
 * Serves the built web app from `webDir`: real files as they are, and index.html for any other GET, so the app's own
 * routes (/w/acme/tasks) load on a refresh, with its link-preview image named in full. Never reaches outside `webDir`.
 */
export function webApp(webDir: string, publicUrl: string): MiddlewareHandler {
  const root = resolve(webDir);
  const rules = readHeaderRules(root);
  const index = join(root, 'index.html');
  // index.html with og:image named in full, read again only when the file changes (a new build).
  let page: { mtimeMs: number; html: string } | null = null;
  return async (c, next) => {
    const path = c.req.path;
    if ((c.req.method !== 'GET' && c.req.method !== 'HEAD') || isServerPath(path)) return next();
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return c.text('Not found', 404);
    }
    if (decoded.includes('\0')) return c.text('Not found', 404);
    let file = resolve(root, `.${decoded}`);
    if (file !== root && !file.startsWith(root + sep)) return c.text('Not found', 404);
    let info = statSync(file, { throwIfNoEntry: false });
    if (info?.isDirectory()) {
      file = join(file, 'index.html');
      info = statSync(file, { throwIfNoEntry: false });
    }
    // _headers is configuration, never a page. Compared without case (and trailing dots or spaces, which Windows drops),
    // since on a case-insensitive disk /_HEADERS opens the same file.
    if (!info?.isFile() || basename(file).toLowerCase().replace(/[. ]+$/, '') === '_headers') {
      // A missing asset is a 404, not the app; any other path is one of the app's own pages.
      if (path.startsWith('/assets/') || extname(path)) return c.text('Not found', 404);
      file = index;
      info = statSync(file, { throwIfNoEntry: false });
      if (!info?.isFile()) return c.text('The web app is not built. Run pnpm build.', 503);
    }
    const headers = new Headers({ 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': String(info.size) });
    const servedPath = file === index ? '/index.html' : path;
    for (const rule of rules) if (matches(rule.pattern, servedPath) || matches(rule.pattern, path)) for (const [k, v] of rule.headers) headers.set(k, v);
    if (file === index) headers.set('Cache-Control', 'no-cache');
    if (file === index) {
      if (page?.mtimeMs !== info.mtimeMs) page = { mtimeMs: info.mtimeMs, html: absoluteOgImage(readFileSync(index, 'utf8'), publicUrl) };
      headers.set('Content-Length', String(Buffer.byteLength(page.html)));
      return new Response(c.req.method === 'HEAD' ? null : page.html, { headers });
    }
    if (c.req.method === 'HEAD') return new Response(null, { headers });
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers });
  };
}
