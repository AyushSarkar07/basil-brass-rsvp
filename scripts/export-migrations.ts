/** Writes src/lib/db/schema.ts migrations to supabase/migrations/*.sql (for the Supabase CLI / SQL editor). */
import { mkdirSync, writeFileSync } from "node:fs";
import { MIGRATIONS } from "../src/lib/db/schema";

mkdirSync("supabase/migrations", { recursive: true });
MIGRATIONS.forEach((m, i) => {
  const file = `supabase/migrations/2026120100000${i}_${m.version.replace(/^\d+_/, "")}.sql`;
  writeFileSync(file, `-- Generated from src/lib/db/schema.ts (${m.version}). Do not edit by hand.\n${m.sql.trim()}\n`);
  console.log("wrote", file);
});
