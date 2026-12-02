import {
  Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryResult,
} from 'kysely';
import type { DB, Db, DbErrorKind } from '@helmspace/db';
import type { BlobObject, BlobStore, Mailer, MailMessage, Realtime, RealtimeNudge } from '@helmspace/core';
import { fromFor, subjectLine } from '@helmspace/mail';

// ---------------------------------------------------------------- D1

/** Kysely dialect for D1, kept here rather than depending on a rarely released package. */
class D1Connection implements DatabaseConnection {
  constructor(private readonly d1: D1Database) {}
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    const res = await this.d1.prepare(q.sql).bind(...(q.parameters as unknown[])).all<R>();
    const changes = res.meta?.changes ?? 0;
    return {
      rows: res.results ?? [],
      ...(changes > 0 ? { numAffectedRows: BigInt(changes) } : {}),
      ...(res.meta?.last_row_id ? { insertId: BigInt(res.meta.last_row_id) } : {}),
    };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('D1 does not support streaming');
  }
}

class D1Driver implements Driver {
  constructor(private readonly d1: D1Database) {}
  async init() {}
  async acquireConnection() {
    return new D1Connection(this.d1);
  }
  async beginTransaction(): Promise<void> {
    throw new Error('D1 has no interactive transactions. Use Db.batch().');
  }
  async commitTransaction() {}
  async rollbackTransaction() {}
  async releaseConnection() {}
  async destroy() {}
}

export function d1Db(d1: D1Database): Db {
  const kysely = new Kysely<DB>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new D1Driver(d1),
      createIntrospector: (db) => new SqliteIntrospector(db),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
  return {
    kysely,
    async batch(statements) {
      if (statements.length === 0) return;
      // D1 limits bound parameters per statement; services chunk large inserts before this point.
      await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...(s.parameters as unknown[]))));
    },
    classifyError(error): DbErrorKind {
      const msg = String((error as Error)?.message ?? error);
      if (/CHECK constraint failed: \w*_guard\b/.test(msg)) return { kind: 'guard' };
      const unique = msg.match(/UNIQUE constraint failed: (\w+)\./);
      if (unique) return { kind: 'unique', table: unique[1]! };
      return { kind: 'other' };
    },
  };
}

// ---------------------------------------------------------------- R2

export function r2Blobs(bucket: R2Bucket): BlobStore {
  return {
    async put(key, body, opts) {
      if (body instanceof ReadableStream && opts.length !== undefined) {
        // R2 takes a stream only when its length is known; FixedLengthStream also fails the put on a short or long body.
        const fixed = new FixedLengthStream(opts.length);
        body.pipeTo(fixed.writable).catch(() => {});
        body = fixed.readable;
      }
      const obj = await bucket.put(key, body as ReadableStream, { httpMetadata: { contentType: opts.contentType } });
      if (!obj) throw new Error(`R2 did not store ${key}`);
      return { size: obj.size };
    },
    async get(key, range): Promise<BlobObject | null> {
      const obj = await bucket.get(key, range ? { range: range.length !== undefined ? { offset: range.offset, length: range.length } : { offset: range.offset } } : undefined);
      if (!obj) return null;
      const r = obj.range as { offset?: number; length?: number } | undefined;
      return {
        body: obj.body,
        size: obj.size,
        contentType: obj.httpMetadata?.contentType,
        ...(range ? { range: { offset: r?.offset ?? range.offset, length: r?.length ?? obj.size - (r?.offset ?? range.offset) } } : {}),
      };
    },
    async head(key) {
      const obj = await bucket.head(key);
      return obj ? { size: obj.size, contentType: obj.httpMetadata?.contentType } : null;
    },
    async delete(keys) {
      // R2 deletes at most 1000 keys per call.
      for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
    },
  };
}

// ---------------------------------------------------------------- Email

/** Cloudflare Email Service, through the Worker's send_email binding. Resend, SES and the console are in @helmspace/mail. */
export function cloudflareMailer(binding: SendEmailBinding, from: string): Mailer {
  return {
    async send(m: MailMessage) {
      await binding.send({ from: fromFor(from, m.fromName, m.fromLocal), to: m.to, subject: subjectLine(m.subject), text: m.text, html: m.html });
    },
  };
}

export interface SendEmailBinding {
  send(message: { from: string; to: string; subject: string; text: string; html: string }): Promise<unknown>;
}

// ---------------------------------------------------------------- Realtime

export function durableObjectRealtime(ns: DurableObjectNamespace): Realtime {
  const room = (workspaceId: string) => ns.get(ns.idFromName(workspaceId));
  return {
    async publish(workspaceId: string, nudge: RealtimeNudge) {
      await room(workspaceId).fetch('https://realtime/publish', { method: 'POST', body: JSON.stringify(nudge) });
    },
    async disconnect(workspaceId: string, match: { userId?: string; sessionHash?: string }) {
      await room(workspaceId).fetch('https://realtime/disconnect', { method: 'POST', body: JSON.stringify(match) });
    },
  };
}

/**
 * One instance per workspace. Holds the apps' WebSockets with the Hibernation API and
 * broadcasts small "something changed" nudges; clients then refetch what they show.
 * Only the Worker can reach it (it is not routable from outside), and the Worker authenticates
 * every connection first and tags it with the person, the session and when the session expires.
 * No timers, so the object can hibernate between messages.
 */
export class WorkspaceRoom implements DurableObject {
  constructor(private readonly state: DurableObjectState) {}

  private close(ws: WebSocket, reason: string) {
    try {
      ws.close(4001, reason);
    } catch {
      /* already closed */
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/publish') {
      const nudge = await request.text();
      const now = Date.now();
      for (const ws of this.state.getWebSockets()) {
        const expires = Number(this.state.getTags(ws).find((t) => t.startsWith('e:'))?.slice(2) ?? 0);
        if (expires && expires < now) {
          this.close(ws, 'session expired');
          continue;
        }
        try {
          ws.send(nudge);
        } catch {
          /* closed */
        }
      }
      return new Response('ok');
    }
    if (url.pathname === '/disconnect') {
      const match = (await request.json()) as { userId?: string; sessionHash?: string };
      const tag = match.sessionHash ? `s:${match.sessionHash}` : match.userId ? `u:${match.userId}` : null;
      if (tag) for (const ws of this.state.getWebSockets(tag)) this.close(ws, 'signed out');
      return new Response('ok');
    }
    if (url.pathname !== '/connect' || request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    const user = request.headers.get('X-Helmspace-User');
    const session = request.headers.get('X-Helmspace-Session');
    const expires = request.headers.get('X-Helmspace-Expires');
    if (!user || !session || !expires) return new Response('Missing identity', { status: 400 });
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [`u:${user}`, `s:${session}`, `e:${expires}`]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === 'ping') ws.send('pong');
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, 'closing');
    } catch {
      /* already closed */
    }
  }
}
