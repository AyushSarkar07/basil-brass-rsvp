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
  await runMigrations(db, (sql) => pg.exec(sql));
  return db;
}

export async function createPostgresDb(url: string): Promise<Db> {
  const postgres = (await import("postgres")).default;
  // prepare:false keeps us compatible with the Supabase transaction pooler.
  const sql = postgres(url, { prepare: false, max: 5, idle_timeout: 20, connect_timeout: 10, onnotice: () => {} });
  type Q = { unsafe: (s: string, p?: unknown[]) => Promise<unknown[]> };
  const make = (q: Q, inTx: boolean): Db => ({
    kind: "postgres",
    async query<T>(text: string, params?: unknown[]) {
      const rows = await q.unsafe(text, normalizeParams(params) as never[]);
      return Array.from(rows) as T[];
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      if (inTx) return fn(this);
      return sql.begin(async (t) => fn(make(t as unknown as Q, true))) as Promise<T>;
    },
    close: () => sql.end({ timeout: 5 }),
  });
  const db = make(sql as unknown as Q, false);
  await runMigrations(db, async (s) => {
    await sql.unsafe(s);
  });
  return db;
}

async function runMigrations(db: Db, exec: (sql: string) => Promise<unknown>) {
  await exec(`create table if not exists schema_migrations (version text primary key, applied_at timestamptz not null default now())`);
  const applied = new Set((await db.query<{ version: string }>(`select version from schema_migrations`)).map((r) => r.version));
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // Advisory lock serialises concurrent cold starts; all DDL is idempotent.
    await exec(`begin;\nselect pg_advisory_xact_lock(727274);\n${m.sql}\ninsert into schema_migrations(version) values ('${m.version}') on conflict do nothing;\ncommit;`);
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
