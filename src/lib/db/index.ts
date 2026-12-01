import { MIGRATIONS } from "./schema";

/**
 * Minimal database interface shared by the Postgres (Supabase) and PGlite drivers.
 * All SQL uses $1-style parameters; values are never interpolated into SQL text.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run fn atomically. Nested calls reuse the outer transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  readonly kind: "postgres" | "pglite";
  close(): Promise<void>;
}

type PGliteLike = {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  exec: (sql: string) => Promise<unknown>;
  transaction: <T>(fn: (tx: { query: PGliteLike["query"]; exec: PGliteLike["exec"] }) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

function normalizeParams(params: unknown[] = []): unknown[] {
  return params.map((p) => {
    if (p !== null && typeof p === "object" && !(p instanceof Date) && !Buffer.isBuffer(p)) return JSON.stringify(p);
    return p;
  });
}

export async function createPgliteDb(dataDir?: string | null): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dataDir && !dataDir.includes("://")) {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dataDir, { recursive: true });
  }
  const pg = (dataDir ? new PGlite(dataDir) : new PGlite()) as unknown as PGliteLike;
  const make = (q: PGliteLike["query"], inTx: boolean): Db => ({
    kind: "pglite",
    async query<T>(sql: string, params?: unknown[]) {
      const res = await q(sql, normalizeParams(params));
      return res.rows as T[];
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      if (inTx) return fn(this);
      return pg.transaction(async (t) => fn(make(t.query.bind(t), true)));
    },
    close: () => pg.close(),
  });
  const db = make(pg.query.bind(pg), false);
  await runMigrations(db, (sql) => pg.exec(`begin;\n${sql};\ncommit;`));
  return db;
}

export async function createPostgresDb(url: string): Promise<Db> {
  const postgres = (await import("postgres")).default;
  // prepare:false keeps us compatible with the Supabase transaction pooler.
  const sql = postgres(url, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} });
  type Q = { unsafe: (s: string, p?: unknown[]) => Promise<unknown[] & { columns?: { name: string; type: number }[] }> };
  // Objects and arrays go to json/jsonb columns as real JSON (sql.json), never as quoted text,
  // which Postgres would store as a JSON *string* (PGlite casts it; real Postgres does not).
  const toParams = (params: unknown[] = []) =>
    params.map((p) => (p !== null && typeof p === "object" && !(p instanceof Date) && !Buffer.isBuffer(p) ? sql.json(p as never) : p));
  const JSON_TYPES = new Set([114, 3802]);
  const make = (q: Q, inTx: boolean): Db => ({
    kind: "postgres",
    async query<T>(text: string, params?: unknown[]) {
      const res = await q.unsafe(text, toParams(params) as never[]);
      const jsonCols = (res.columns ?? []).filter((c) => JSON_TYPES.has(c.type)).map((c) => c.name);
      const rows = Array.from(res) as Record<string, unknown>[];
      if (jsonCols.length)
        for (const r of rows)
          for (const c of jsonCols) {
            const v = r[c];
            // Repair values that were stored double-encoded before this fix.
            if (typeof v === "string" && /^[\[{]/.test(v.trim())) {
              try {
                r[c] = JSON.parse(v);
              } catch {
                /* leave as is */
              }
            }
          }
      return rows as T[];
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      if (inTx) return fn(this);
      return sql.begin(async (t) => fn(make(t as unknown as Q, true))) as Promise<T>;
    },
    close: () => sql.end({ timeout: 5 }),
  });
  const db = make(sql as unknown as Q, false);
  // Each migration runs inside sql.begin (postgres.js forbids raw BEGIN on a pooled connection).
  await runMigrations(db, async (stmt) => {
    await sql.begin(async (t) => {
      await t.unsafe(stmt);
    });
  });
  return db;
}

async function runMigrations(db: Db, exec: (sql: string) => Promise<unknown>) {
  await exec(`create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`);
  const applied = new Set((await db.query<{ version: string }>(`select version from schema_migrations`)).map((r) => r.version));
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // The advisory lock serialises concurrent cold starts; all DDL is idempotent. The caller wraps this in a transaction.
    await exec(`select pg_advisory_xact_lock(727274);\n${m.sql}\ninsert into schema_migrations(version) values ('${m.version}') on conflict do nothing;`);
  }
}

const g = globalThis as unknown as { __bbDb?: Promise<Db> };

/** Process-wide database singleton. DATABASE_URL → Supabase Postgres, otherwise PGlite. */
export function getDb(): Promise<Db> {
  if (!g.__bbDb) {
    const url = process.env.DATABASE_URL?.trim();
    const p = url
      ? createPostgresDb(url)
      : createPgliteDb(process.env.PGLITE_DATA_DIR?.trim() || (process.env.VERCEL ? null : ".data/pglite"));
    g.__bbDb = p.catch((e) => {
      g.__bbDb = undefined;
      throw e;
    });
  }
  return g.__bbDb;
}
