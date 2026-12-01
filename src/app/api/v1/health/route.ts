import { ok, route } from "@/lib/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = route(async (ctx) => {
  await ctx.db.query("select 1");
  return ok({
    status: "healthy",
    email_mode: ctx.config.emailMode,
    ai_provider: ctx.config.aiProvider,
    database: ctx.db.kind,
    persistent: ctx.db.kind === "postgres" || !!ctx.config.pgliteDataDir,
    demo_tools: ctx.config.emailMode === "mock",
  });
});
