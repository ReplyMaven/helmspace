import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import type { BlobObject, BlobStore } from '@helmspace/core';
import type { AwsCredentials } from '@helmspace/mail';

type Body = ReadableStream | ArrayBuffer | Uint8Array | string;

/**
 * Keys are made by the server (<workspace>/<task>/<attachment>/<file name>, avatars/<id>/<random>.<ext>). A file name
 * may hold spaces or start with a dot, so the check is about structure: no empty, "." or ".." parts, no backslashes,
 * no control characters, nothing absolute.
 */
function checkKey(key: string) {
  const parts = key.split('/');
  if (!key || key.length > 1024 || /[\\\x00-\x1f\x7f]/.test(key) || parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`Bad storage key: ${key}`);
  }
}

function toNodeStream(body: Body): Readable {
  if (typeof body === 'string') return Readable.from([Buffer.from(body)]);
  if (body instanceof ArrayBuffer) return Readable.from([Buffer.from(body)]);
  if (body instanceof Uint8Array) return Readable.from([Buffer.from(body.buffer, body.byteOffset, body.byteLength)]);
  return Readable.fromWeb(body as import('node:stream/web').ReadableStream);
}

/**
 * Files on the local disk, under `root`: the one-container setup, with the directory in a volume. Each file has a
 * small .meta.json beside it for its content type. Writes go to a temporary file and are renamed into place, so a
 * failed or short upload never leaves half a file under a real key.
 */
export function diskBlobs(root: string): BlobStore {
  const base = resolve(root);
  const pathOf = (key: string) => {
    checkKey(key);
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new Error(`Bad storage key: ${key}`);
    return p;
  };
  const metaOf = (p: string) => `${p}.meta.json`;
  return {
    async put(key, body, opts) {
      const p = pathOf(key);
      await mkdir(dirname(p), { recursive: true });
      const tmp = join(dirname(p), `.${randomUUID()}.part`);
      const metaTmp = join(dirname(p), `.${randomUUID()}.part`);
      let size = 0;
      const count = new Transform({
        transform(chunk: Buffer, _enc, done) {
          size += chunk.length;
          if (opts.length !== undefined && size > opts.length) return done(new Error('Body is longer than its stated length'));
          done(null, chunk);
        },
      });
      try {
        await pipeline(toNodeStream(body), count, createWriteStream(tmp));
        if (opts.length !== undefined && size !== opts.length) throw new Error('Body is shorter than its stated length');
        await rename(tmp, p);
        // The type goes in beside it the same way, so a reader never sees a half-written one.
        await writeFile(metaTmp, JSON.stringify({ contentType: opts.contentType }));
        await rename(metaTmp, metaOf(p));
      } catch (e) {
        await rm(tmp, { force: true });
        await rm(metaTmp, { force: true });
        throw e;
      }
      return { size };
    },
    async get(key, range): Promise<BlobObject | null> {
      const p = pathOf(key);
      const info = await stat(p).catch(() => null);
      if (!info?.isFile()) return null;
      const contentType = await readMeta(metaOf(p));
      if (!range) return { body: Readable.toWeb(createReadStream(p)) as ReadableStream, size: info.size, ...(contentType ? { contentType } : {}) };
      const offset = Math.min(range.offset, info.size);
      const length = Math.max(0, Math.min(range.length ?? info.size - offset, info.size - offset));
      const body = length === 0 ? Readable.from([]) : createReadStream(p, { start: offset, end: offset + length - 1 });
      return { body: Readable.toWeb(body) as ReadableStream, size: info.size, ...(contentType ? { contentType } : {}), range: { offset, length } };
    },
    async head(key) {
      const p = pathOf(key);
      const info = await stat(p).catch(() => null);
      if (!info?.isFile()) return null;
      const contentType = await readMeta(metaOf(p));
      return { size: info.size, ...(contentType ? { contentType } : {}) };
    },
    async delete(keys) {
      for (const key of keys) {
        const p = pathOf(key);
        await rm(p, { force: true });
        await rm(metaOf(p), { force: true });
      }
    },
  };
}

async function readMeta(file: string): Promise<string | undefined> {
  try {
    return (JSON.parse(await readFile(file, 'utf8')) as { contentType?: string }).contentType;
  } catch {
    return undefined;
  }
}

/** Lets go of a response body nobody reads. */
const discard = (res: Response) => res.body?.cancel().catch(() => {});

export interface S3Options {
  bucket: string;
  region: string;
  /** Prefix inside the bucket, so files and the Litestream replica can share one bucket. */
  prefix?: string;
  /** An S3-compatible endpoint (MinIO, R2, Backblaze); addressed path-style. Omit for AWS. */
  endpoint?: string;
  credentials: () => Promise<AwsCredentials>;
  fetch?: typeof fetch;
}

/** Files in an S3 bucket (or an S3-compatible one), through its REST API. */
export function s3Blobs(o: S3Options): BlobStore {
  const prefix = o.prefix ? `${o.prefix.replace(/\/+$/, '')}/` : '';
  const urlOf = (key: string) => {
    checkKey(key);
    const path = `${prefix}${key}`.split('/').map(encodeURIComponent).join('/');
    return o.endpoint ? `${o.endpoint.replace(/\/$/, '')}/${o.bucket}/${path}` : `https://${o.bucket}.s3.${o.region}.amazonaws.com/${path}`;
  };
  const call = async (url: string, init: RequestInit) => {
    const aws = new AwsClient({ ...(await o.credentials()), region: o.region, service: 's3' });
    return (o.fetch ?? fetch)(await aws.sign(url, init));
  };
  return {
    async put(key, body, opts) {
      // S3 needs the length up front. A stream with a stated length goes as it is; anything else is read first.
      let payload: BodyInit;
      let length: number;
      if (body instanceof ReadableStream && opts.length !== undefined) {
        payload = body;
        length = opts.length;
      } else {
        const bytes: Uint8Array<ArrayBuffer> = body instanceof ReadableStream ? new Uint8Array(await new Response(body).arrayBuffer())
          : typeof body === 'string' ? new TextEncoder().encode(body) : body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body);
        payload = bytes;
        length = bytes.byteLength;
      }
      const res = await call(urlOf(key), {
        method: 'PUT', body: payload,
        headers: { 'Content-Type': opts.contentType, 'Content-Length': String(length), 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD' },
        ...(payload instanceof ReadableStream ? { duplex: 'half' } : {}),
      } as RequestInit);
      if (!res.ok) throw new Error(`S3 put ${key} failed: ${res.status} ${await res.text()}`);
      await discard(res);
      return { size: length };
    },
    async get(key, range): Promise<BlobObject | null> {
      const headers: Record<string, string> = {};
      if (range) headers.Range = `bytes=${range.offset}-${range.length !== undefined ? range.offset + range.length - 1 : ''}`;
      const res = await call(urlOf(key), { method: 'GET', headers });
      // A body not handed on is cancelled, so its connection goes back to the pool now, not at garbage collection.
      if (res.status === 404) {
        await discard(res);
        return null;
      }
      if (res.status === 416) {
        await discard(res);
        const head = await this.head(key);
        return head ? { body: new Response('').body!, size: head.size, ...(head.contentType ? { contentType: head.contentType } : {}), range: { offset: head.size, length: 0 } } : null;
      }
      if (!res.ok || !res.body) {
        await discard(res);
        throw new Error(`S3 get ${key} failed: ${res.status}`);
      }
      const contentType = res.headers.get('Content-Type') ?? undefined;
      const cr = /bytes (\d+)-(\d+)\/(\d+)/.exec(res.headers.get('Content-Range') ?? '');
      if (range && cr) {
        return { body: res.body, size: Number(cr[3]), ...(contentType ? { contentType } : {}), range: { offset: Number(cr[1]), length: Number(cr[2]) - Number(cr[1]) + 1 } };
      }
      const size = Number(res.headers.get('Content-Length'));
      return { body: res.body, size, ...(contentType ? { contentType } : {}), ...(range ? { range: { offset: 0, length: size } } : {}) };
    },
    async head(key) {
      const res = await call(urlOf(key), { method: 'HEAD' });
      await discard(res);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`S3 head ${key} failed: ${res.status}`);
      const contentType = res.headers.get('Content-Type') ?? undefined;
      return { size: Number(res.headers.get('Content-Length')), ...(contentType ? { contentType } : {}) };
    },
    async delete(keys) {
      for (let i = 0; i < keys.length; i += 10) {
        await Promise.all(keys.slice(i, i + 10).map(async (key) => {
          const res = await call(urlOf(key), { method: 'DELETE' });
          await discard(res);
          if (!res.ok && res.status !== 404) throw new Error(`S3 delete ${key} failed: ${res.status}`);
        }));
      }
    },
  };
}
