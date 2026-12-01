import { ok, route } from "@/lib/http";
import { getMetrics } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/metrics — system-wide operational metrics (measured, never estimated savings). */
export const GET = route(async (ctx) => ok({ metrics: await getMetrics(ctx.db), ai_provider: ctx.config.aiProvider }));
