import { ok, route, type Params, requireReader } from "@/lib/http";
import { getEventByCode } from "@/lib/services/repo";
import { runDueJobs } from "@/lib/services/scheduler";
import { getEventStatus } from "@/lib/services/status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/v1/events/:eventId — status. Also runs any due jobs for this event (lazy scheduler tick). */
export const GET = route(async (ctx, req, { params }: Params<"eventId">) => {
  requireReader(ctx, req);
  const { eventId } = await params;
  const ev = await getEventByCode(ctx.db, eventId);
  if (ev.event_status === "ACTIVE" || ev.event_status === "CLOSING") await runDueJobs(ctx, { eventId: ev.id });
  return ok(await getEventStatus(ctx, eventId));
});
