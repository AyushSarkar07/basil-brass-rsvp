import { ok, requireCron, route } from "@/lib/http";
import { runDueJobs } from "@/lib/services/scheduler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** GET|POST /api/v1/scheduler/run — execute due jobs. Protected by CRON_SECRET when set. */
const handler = route(async (ctx, req) => {
  requireCron(ctx, req);
  const r = await runDueJobs(ctx, { forcePoll: true }); // also checks the Gmail inbox for replies now
  return ok({ ran_at: ctx.clock.now(), ...r });
});
export const GET = handler;
export const POST = handler;
