import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler,
  type CompiledQuery, type DatabaseConnection, type Driver, type QueryResult,
} from 'kysely';
import type { DB, Db, DbErrorKind } from '@helmspace/db';

type Sqlite = Database.Database;

/** better-sqlite3 binds numbers, strings, bigints, buffers and null; D1 also takes booleans (as 1 and 0). */
const bindable = (params: readonly unknown[]) => params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p === undefined ? null : p));

class SqliteConnection implements DatabaseConnection {
  constructor(private readonly db: Sqlite) {}
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    const stmt = this.db.prepare(q.sql);
    const params = bindable(q.parameters);
    if (stmt.reader) return { rows: stmt.all(...params) as R[] };
    const info = stmt.run(...params);
    return {
      rows: [],
      ...(info.changes > 0 ? { numAffectedRows: BigInt(info.changes) } : {}),
      ...(info.lastInsertRowid ? { insertId: BigInt(info.lastInsertRowid) } : {}),
    };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('Streaming is not used');
  }
}

/** Behaves like D1 on purpose: no interactive transactions, so code that runs here also runs on Cloudflare. */
class SqliteDriver implements Driver {
  constructor(private readonly db: Sqlite) {}
  async init() {}
  async acquireConnection() {
    return new SqliteConnection(this.db);
  }
  async beginTransaction(): Promise<void> {
    throw new Error('No interactive transactions: use Db.batch().');
  }
  async commitTransaction() {}
  async rollbackTransaction() {}
  async releaseConnection() {}
  async destroy() {}
}

/**
 * Opens (or creates) the SQLite file. WAL mode, which Litestream needs to replicate it, a busy timeout for the rare
 * moment Litestream holds a read lock, and foreign keys on, as D1 has them.
 */
export function openSqlite(file: string): Sqlite {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  return db;
}

/** The database port over one SQLite file: reads through Kysely, writes as all-or-nothing batches, as on D1. */
export function sqliteDb(db: Sqlite): Db {
  const kysely = new Kysely<DB>({
    dialect: {
      createAdapter: () => new SqliteAdapter(),
      createDriver: () => new SqliteDriver(db),
      createIntrospector: (k) => new SqliteIntrospector(k),
      createQueryCompiler: () => new SqliteQueryCompiler(),
    },
  });
  return {
    kysely,
    async batch(statements) {
      if (statements.length === 0) return;
      const prepared = statements.map((s) => ({ stmt: db.prepare(s.sql), params: bindable(s.parameters) }));
      // BEGIN IMMEDIATE takes the write lock up front, waiting out busy_timeout if another connection (Litestream, a
      // second process) holds it. A deferred transaction would instead fail with SQLITE_BUSY when it upgrades.
      db.transaction(() => {
        for (const p of prepared) p.stmt.run(...p.params);
      }).immediate();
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

/**
 * Applies the migrations in `dir` that have not run yet, in name order, each in its own transaction. They are recorded
 * in d1_migrations, the table Wrangler uses, so the same database file means the same thing on both runtimes.
 */
export function migrate(db: Sqlite, dir: string): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`);
  const done = new Set((db.prepare('SELECT name FROM d1_migrations').all() as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const sql = readFileSync(join(dir, name), 'utf8');
    db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(name);
    }).immediate();
    applied.push(name);
  }
  return applied;
}
